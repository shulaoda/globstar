import { readFileSync } from "node:fs";
import { GCProfiler } from "node:v8";
import { bench, run, group, summary, do_not_optimize } from "mitata";

const MAX_BUILDS = 1000;
// The builds a memory trial keeps hold their compiled regex code at once,
// and V8's code space ran out at 50,000 members (500 picomatch builds of
// infix-dirs-100, ~100 MB of code), far below the heap limit.
const MEMBERS_PER_TRIAL = 20_000;
const TRIALS = 3;
const PEAK_TRIALS = 9;

const fixture = (name) =>
  readFileSync(new URL(`../../../fixtures/bench/${name}`, import.meta.url), "utf8")
    .split("\n")
    .filter((l) => l !== "" && !l.startsWith("#"));

const flag = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
// `--lib=<name>` times that library alone, so that the timed call meets
// one library's matchers only, as in a program that uses it. The A/B
// driver (`bench.mjs --compare`) passes `--compare`, which adds the
// directory rows and drops the memory table, and `--only=<regex>`, which
// registers only the groups it matches. `--peak` prints the peak memory
// table alone.
const LIB = flag("lib");
const ONLY = new RegExp(flag("only") ?? "");
const COMPARE = process.argv.includes("--compare");
const PEAK = process.argv.includes("--peak");

export const PATHS = fixture("paths.txt");
// The directories above PATHS, each once, in the order a walk meets them.
const DIRS = [];
for (const path of PATHS) {
  for (let at = path.indexOf("/"); at >= 0; at = path.indexOf("/", at + 1)) {
    const dir = path.slice(0, at);
    if (!DIRS.includes(dir)) DIRS.push(dir);
  }
}
export const PATTERNS = fixture("single.tsv").map((l) => l.split("\t"));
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

const MISS = "crates/core/src/foo";

// Every library answers as the first does on every path and on MISS, which
// the first does not match.
function assertAgree(libs, inputs) {
  const [[first, build0, run0], ...rest] = libs;
  for (const input of inputs) {
    const want = build0(input);
    if (run0(want, MISS)) {
      throw new Error(`${first} matches ${MISS} with ${JSON.stringify(input)}: not a miss`);
    }
    const others = rest.map(([name, build, run]) => [name, build(input), run]);
    for (const path of [...PATHS, MISS]) {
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
  if (LIB !== undefined && !libs.some(([name]) => name === LIB)) {
    throw new Error(`no library ${LIB}`);
  }
  const timed = LIB === undefined ? libs : libs.filter(([name]) => name === LIB);

  const timedGroup = (name, f) => ONLY.test(name) && group(name, f);

  if (PEAK) {
    assertAgree(libs, inputs);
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
    timedGroup(`match: ${label}`, () => {
      summary(() => {
        for (const [name, build, call] of timed) {
          const m = build(input);
          bench(name, () => {
            for (const path of PATHS) do_not_optimize(call(m, path));
          });
        }
      });
    });
  }

  const [dirName, dirBuild, dirCall] = dirLib;
  if (COMPARE && (LIB === undefined || LIB === dirName)) {
    for (const [label, input] of rows) {
      timedGroup(`dir: ${label}`, () => {
        const m = dirBuild(input);
        bench(dirName, () => {
          for (const dir of DIRS) do_not_optimize(dirCall(m, dir));
        });
      });
    }
  }

  // A fresh input is made outside the timing: mitata computes a yield's
  // numbered parameters before it starts the clock.
  for (const [label, input] of rows) {
    timedGroup(`build: ${label}`, () => {
      summary(() => {
        for (const [name, build] of timed) {
          bench(name, function* () {
            yield { [0]: () => freshen(input), bench: (p) => do_not_optimize(build(p)) };
          });
        }
      });
    });
    timedGroup(`compile: ${label}`, () => {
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
  assertAgree(libs, inputs);
  if (COMPARE) return;

  console.log(`\n===== MEMORY (median of ${TRIALS}, B/matcher) =====\n`);
  memoryTable(header, rows, timed, (build, call, input) =>
    medianOf(TRIALS, () => trialMem(build, call, input, freshen)),
  );
}

function memoryTable(header, rows, libs, cell) {
  const head = [header.padEnd(22), ...libs.map(([name]) => name.padStart(12))].join(" | ");
  console.log(head);
  console.log("-".repeat(head.length));
  for (const [label, input] of rows) {
    const cells = libs.map(([, build, call]) =>
      `${Math.round(cell(build, call, input))} B`.padStart(12),
    );
    console.log([label.padEnd(22), ...cells].join(" | "));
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
  const n = Math.min(MAX_BUILDS, Math.max(20, Math.floor(MEMBERS_PER_TRIAL / members)));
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
    const pattern = freshen(input);
    gcSweep();
    const gcs = new GCProfiler();
    gcs.start();
    const before = process.memoryUsage();
    const m = build(pattern);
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
