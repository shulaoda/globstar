import { readFileSync } from "node:fs";
import { GCProfiler } from "node:v8";
import { bench, run, group, summary, do_not_optimize } from "mitata";

const N_TRIAL = 1000;
// The builds a memory trial keeps hold their compiled regex code at once,
// and V8's code space ran out at 50,000 members (500 picomatch builds of
// infix-dirs-100, ~100 MB of code), far below the heap limit.
const MEMBERS_PER_TRIAL = 20_000;
const TRIALS = 5;
const PEAK_TRIALS = 9;

const fixture = (name) =>
  readFileSync(new URL(`../../../fixtures/bench/${name}`, import.meta.url), "utf8")
    .split("\n")
    .filter((l) => l !== "" && !l.startsWith("#"));

export const PATHS = fixture("paths.txt");
// The directories above PATHS, each once, in the order a walk meets them.
export const DIRS = [];
for (const path of PATHS) {
  for (let at = path.indexOf("/"); at >= 0; at = path.indexOf("/", at + 1)) {
    const dir = path.slice(0, at);
    if (!DIRS.includes(dir)) DIRS.push(dir);
  }
}
export const PATTERNS = fixture("single.tsv").map((l) => {
  const [label, pattern] = l.split("\t");
  return [label, pattern];
});
export const PATTERN_SETS = [
  ...fixture("sets.tsv").map((l) => {
    const [label, ...patterns] = l.split("\t");
    return [label, patterns];
  }),
  ["ignore-list-40", fixture("ignore-list.txt")],
  ["file-list-100", fixture("file-list.txt")],
  ["gitignore-89", fixture("gitignore-list.txt")],
];
const ALL_CASES = [
  ...new Set([...PATTERNS.map(([, p]) => p), ...PATTERN_SETS.flatMap(([, ps]) => ps)]),
];
PATTERN_SETS.push(
  ["infix-dirs-100", fixture("infix-list.txt")],
  ["global-586", fixture("gitignore-global.txt")],
  ["openssl-500", fixture("gitignore-openssl.txt")],
  ["joomla-705", fixture("gitignore-joomla.txt")],
  ["all-cases", ALL_CASES],
);

let count = 0;

// The patterns of one build with one new tag each, so V8 has seen no RegExp
// source before: put after the last literal byte outside a class, where it
// changes no wildcard, and the same in every member, so the members still
// share what they shared and the set keeps its shape.
export function fresh(patterns) {
  const tag = "q" + (count++).toString(36);
  return patterns.map((p) => {
    let at = p.length;
    for (let i = 0; i < p.length; i++) {
      const c = p[i];
      if (c === "\\") i++;
      else if (c === "[") i = Math.max(i, p.indexOf("]", i + 2));
      else if (!"*?{},/!".includes(c)) at = i + 1;
    }
    return p.slice(0, at) + tag + p.slice(at);
  });
}

export const MISS = "crates/core/src/foo";

export function assertMisses(libs, inputs, path) {
  for (const [name, build, run] of libs) {
    for (const input of inputs) {
      if (run(build(input), path)) {
        throw new Error(`${name} matches ${path} with ${JSON.stringify(input)}: not a miss`);
      }
    }
  }
}

export function assertAgree(libs, inputs, paths) {
  for (const input of inputs) {
    const [[first, build0, run0], ...rest] = libs;
    const want = build0(input);
    const others = rest.map(([name, build, run]) => [name, build(input), run]);
    for (const path of paths) {
      const expected = run0(want, path);
      for (const [name, m, run] of others) {
        if (run(m, path) !== expected) {
          throw new Error(`${name} and ${first} disagree on ${JSON.stringify(input)} / ${path}`);
        }
      }
    }
  }
}

// `dirLib`: globstar's directory call in the shape of a `libs` entry; no
// other library has the call.
export async function matcherBench(header, rows, libs, freshen, dirLib) {
  if (!global.gc) {
    console.error("Run with --expose-gc");
    process.exit(1);
  }
  const inputs = rows.map(([, input]) => input);
  // `--lib=<name>` times that library alone, so that the timed call meets
  // one library's matchers only, as in a program that uses it.
  const lib = process.argv.find((a) => a.startsWith("--lib="))?.slice(6);
  if (lib !== undefined && !libs.some(([name]) => name === lib)) {
    throw new Error(`no library ${lib}`);
  }
  const timed = lib === undefined ? libs : libs.filter(([name]) => name === lib);

  if (process.argv.includes("--peak")) {
    assertAgree(libs, inputs, [...PATHS, MISS]);
    assertMisses(libs, inputs, MISS);
    console.log(`===== PEAK MEMORY (median of ${PEAK_TRIALS}, B/build) =====\n`);
    const bias = peakOf(
      () => null,
      () => false,
      null,
      (x) => x,
    );
    memoryTable(
      header,
      rows,
      timed,
      (build, call, input) => peakOf(build, call, input, freshen) - bias,
    );
    return;
  }

  // Match and directory rows time every path (directory) per iteration, as
  // criterion does; the driver divides a match row by the number of paths.
  for (const [label, input] of rows) {
    const matchers = timed.map(([name, build, call]) => [name, build(input), call]);
    group(`match: ${label}`, () => {
      summary(() => {
        for (const [name, m, call] of matchers) {
          bench(name, () => {
            for (const path of PATHS) do_not_optimize(call(m, path));
          });
        }
      });
    });
  }

  const [dirName, dirBuild, dirCall] = dirLib;
  if (lib === undefined || lib === dirName) {
    for (const [label, input] of rows) {
      const m = dirBuild(input);
      group(`dir: ${label}`, () => {
        bench(dirName, () => {
          for (const dir of DIRS) do_not_optimize(dirCall(m, dir));
        });
      });
    }
  }

  // A fresh input is made outside the timing: mitata computes a yield's
  // numbered parameters before it starts the clock.
  for (const [label, input] of rows) {
    group(`build: ${label}`, () => {
      summary(() => {
        for (const [name, build] of timed) {
          bench(name, function* () {
            yield { [0]: () => freshen(input), bench: (p) => do_not_optimize(build(p)) };
          });
        }
      });
    });
    group(`compile: ${label}`, () => {
      summary(() => {
        for (const [name, build, call] of timed) {
          bench(name, function* () {
            yield {
              [0]: () => freshen(input),
              bench: (p) => do_not_optimize(call(build(p), MISS)),
            };
          });
        }
      });
    });
  }

  await run({ format: "mitata" });
  // After the timing: the check calls each library's `call` on every row's
  // matchers, and V8's feedback there would carry into the timed rows.
  assertAgree(libs, inputs, [...PATHS, MISS]);
  assertMisses(libs, inputs, MISS);

  console.log(`\n===== MEMORY (median of ${TRIALS}, B/matcher) =====\n`);
  memoryTable(header, rows, timed, (build, call, input) =>
    medianOf(TRIALS, () => trialMem(build, call, input, freshen)),
  );
}

function memoryTable(header, rows, libs, cell) {
  const widths = [22, 12, 16, 12, 12, 12];
  const head = [header, ...libs.map(([n]) => n)]
    .map((s, i) => s.padEnd(widths[i] || 12))
    .join(" | ");
  console.log(head);
  console.log("-".repeat(head.length));
  for (const [label, input] of rows) {
    const cells = [label.padEnd(widths[0])];
    libs.forEach(([, build, call], i) => {
      cells.push(`${Math.round(cell(build, call, input))} B`.padStart(widths[i + 1] || 12));
    });
    console.log(cells.join(" | "));
  }
}

function gcSweep() {
  for (let i = 0; i < 3; i++) global.gc();
}
const heap = (m) => m.heapUsed + m.arrayBuffers;
function snapHeap() {
  gcSweep();
  return heap(process.memoryUsage());
}

function trialMem(build, call, input, freshen) {
  const members = Array.isArray(input) ? input.length : 1;
  const n = Math.min(N_TRIAL, Math.max(20, Math.floor(MEMBERS_PER_TRIAL / members)));
  for (let i = 0; i < 100; i++) call(build(freshen(input)), PATHS[0]);
  gcSweep();
  const before = snapHeap();
  const arr = Array.from({ length: n });
  for (let i = 0; i < n; i++) {
    arr[i] = build(freshen(input));
    for (const path of PATHS) call(arr[i], path);
  }
  const after = snapHeap();
  // Read after the snapshot, so that the builds are still alive in it.
  return Math.max(0, (after - before) / arr.length);
}

function trialPeak(build, call, input, freshen) {
  for (let tries = 0; tries < 10; tries++) {
    const fresh = freshen(input);
    gcSweep();
    const gcs = new GCProfiler();
    gcs.start();
    const before = process.memoryUsage();
    const m = build(fresh);
    for (let i = 0; i < PATHS.length; i++) call(m, PATHS[i]);
    const after = process.memoryUsage();
    if (gcs.stop().statistics.length === 0) return heap(after) - heap(before);
  }
  throw new Error("a GC ran in every try: raise --min-semi-space-size");
}

function peakOf(build, call, input, freshen) {
  for (let i = 0; i < 100; i++) call(build(freshen(input)), PATHS[0]);
  const trial = () => trialPeak(build, call, input, freshen);
  for (let i = 0; i < 5; i++) trial();
  return medianOf(PEAK_TRIALS, trial);
}

function medianOf(n, sample) {
  const xs = Array.from({ length: n }, sample).sort((a, b) => a - b);
  return xs[Math.floor(n / 2)];
}
