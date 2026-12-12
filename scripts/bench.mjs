#!/usr/bin/env node
// BENCHMARKS.md: globstar against the ecosystem libraries in five tables
// (build, build + first non-match, match, memory, peak memory) and its
// directory match in a sixth, for single and multi-pattern matchers, plus
// the walkers, Rust and JS columns side by side.
//
//   node scripts/bench.mjs              # full run (~5 min on Apple Silicon)
//   node scripts/bench.mjs --skip-rust  # JS only
//   node scripts/bench.mjs --skip-js    # Rust only
//   node scripts/bench.mjs --compare <rev> [--rounds 3] [--only <regex>]
//                                       # A/B against <rev>, to stdout

import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DIRS, PATHS, PATTERNS, PATTERN_SETS } from "../packages/bench/benches/shared.js";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
process.chdir(ROOT);

const args = new Set(process.argv.slice(2));
const SKIP_RUST = args.has("--skip-rust");
const SKIP_JS = args.has("--skip-js");

// What made the run, read before it: the tree it ran on and the load the
// machine had.
const sh = (cmd, argv) => spawnSync(cmd, argv, { encoding: "utf8" }).stdout?.trim() ?? "?";
const HEAD = sh("git", ["rev-parse", "--short", "HEAD"]);
const DIRTY = sh("git", ["status", "--porcelain"]) === "" ? "" : "-dirty";
const LOAD_AT_START = os.loadavg()[0].toFixed(2);

// Every step gets these few variables and no others, so that the shell's
// own (their size moves the stack) do not move a cell between runs.
const KEEP = [
  "PATH",
  "HOME",
  "USERPROFILE",
  "SystemRoot",
  "TMPDIR",
  "TEMP",
  "TMP",
  "CARGO_HOME",
  "RUSTUP_HOME",
];
const BASE_ENV = Object.fromEntries(
  KEEP.flatMap((k) => (process.env[k] === undefined ? [] : [[k, process.env[k]]])),
);

const SINGLE_PATTERNS = PATTERNS.map(([label]) => label);
const MULTI_SETS = PATTERN_SETS.map(([label]) => label);

const WALKER_LABELS = ["small", "large"].flatMap((scale) =>
  ["multi-small", "multi-huge", "rooted", "ignore"].map((set) => `${scale}_${set}`),
);

let failed = false;

// Every function on a 64-byte boundary and every jump target on a 32-byte
// one: without them, code placement alone moved a 2 ns row 1.7× between
// builds that ran the same instructions.
const RUST_ENV = {
  ...BASE_ENV,
  RUSTFLAGS: "-C llvm-args=-align-all-functions=6 -C llvm-args=-align-all-nofallthru-blocks=5",
  CARGO_TARGET_DIR: "target/bench",
};

function step(name, cmd, argv) {
  process.stderr.write(`\n[bench] ${name} → ${cmd} ${argv.join(" ")}\n`);
  const t0 = Date.now();
  const res = spawnSync(cmd, argv, {
    stdio: ["inherit", "pipe", "pipe"],
    encoding: "utf-8",
    env: cmd === "cargo" ? RUST_ENV : BASE_ENV,
  });
  const dt = ((Date.now() - t0) / 1000).toFixed(1);
  if (res.status !== 0) {
    failed = true;
    process.stderr.write(`[bench]   FAILED in ${dt}s (exit ${res.status})\n`);
    process.stderr.write((res.stderr || "").slice(0, 2000));
  } else {
    process.stderr.write(`[bench]   ok in ${dt}s\n`);
  }
  return (res.stdout || "") + (res.stderr || "");
}

// eslint-disable-next-line no-control-regex
const stripAnsi = (s) => s.replace(/\u001b\[[0-9;]*m/g, "");

const UNIT_FACTOR = { ps: 0.001, ns: 1, µs: 1000, ms: 1_000_000, s: 1_000_000_000 };
const UNIT = `(?:${Object.keys(UNIT_FACTOR).join("|")})`;

function parseCriterion(text) {
  const out = {};
  const re = new RegExp(
    `^([\\w\\-]+)/([\\w\\-().]+)\\s+time:\\s+` +
      `\\[[\\d.]+\\s${UNIT}\\s([\\d.]+)\\s(${UNIT})\\s[\\d.]+\\s${UNIT}\\]`,
    "gm",
  );
  let m;
  while ((m = re.exec(text))) {
    const [, group, bench, mid, unit] = m;
    (out[group] ??= {})[bench] = `${mid} ${unit}`;
  }
  return out;
}

// A row mitata marks with `!` (its time is near an empty loop's) is no
// number to trust: the run fails.
function parseMitata(text) {
  const out = {};
  let group = null;
  for (const line of stripAnsi(text).split("\n")) {
    const g = line.match(/^•\s+(.+?)\s*$/);
    if (g) {
      group = g[1];
      out[group] = {};
      continue;
    }
    const b = line.match(new RegExp(`^([A-Za-z][\\w\\-_().\\s]*?)\\s+([\\d.]+)\\s*(${UNIT})/iter`));
    if (b && group) {
      const [, name, v, u] = b;
      if (line.endsWith(" !")) {
        process.stderr.write(`[bench] mitata finds ${group} / ${name.trim()} optimized out\n`);
        failed = true;
      }
      out[group][name.trim()] = `${v} ${u}`;
    }
  }
  return out;
}

function parseTable(text, headerHint) {
  const split = (line) =>
    (line.includes("|") ? line.split(/\s*\|\s*/) : line.split(/\s{2,}/))
      .map((c) => c.trim())
      .filter(Boolean);
  const lines = text.split("\n").map((l) => l.trimEnd());
  const out = {};
  let cols = null;
  for (const line of lines) {
    if (!line.trim()) continue;
    if (line.includes(headerHint) && cols === null) {
      cols = split(line);
      continue;
    }
    if (!cols) continue;
    if (line.match(/^[-\s|]+$/)) continue;
    const cells = split(line);
    if (cells.length !== cols.length) continue;
    const row = {};
    for (let i = 1; i < cols.length; i++) row[cols[i]] = cells[i];
    out[cells[0]] = row;
  }
  return out;
}

function timeToNs(s) {
  const m = s.match(new RegExp(`^([\\d.]+)\\s*(${UNIT})$`));
  if (!m) return null;
  return parseFloat(m[1]) * UNIT_FACTOR[m[2]];
}

// The unit that puts the value in [1, 1000).
function nsToString(ns) {
  for (const u of Object.keys(UNIT_FACTOR)) {
    const factor = UNIT_FACTOR[u];
    if (ns < factor * 1000 || u === "s") {
      return `${(ns / factor).toFixed(2)} ${u}`;
    }
  }
}

function formatCell(val, opts = {}) {
  if (!val || val === "—") return val;
  const ns = timeToNs(val);
  if (ns !== null) {
    const scaled = opts.divideBy ? ns / opts.divideBy : ns;
    return nsToString(scaled);
  }
  // A bare integer (the Rust memory tools), or JS's `424 B`.
  if (/^\d+$/.test(val) && opts.isMem) return bytesToKb(parseInt(val, 10));
  const m = val.match(/^([\d.]+)\s*B$/);
  if (m) return bytesToKb(parseFloat(m[1]));
  return val;
}

function bytesToKb(bytes) {
  return `${(bytes / 1024).toFixed(2)} KB`;
}

// Side A is this tree with the four packages' `src/` from <rev>, side B
// this tree, so both run the same bench code. Each round runs the two
// sides' own binaries and processes in turn, the first side alternating;
// a cell is B's fastest time over A's. A control library runs the same
// code on both sides, so its cells show the noise: a globstar cell further
// from 1 than every control cell of its section is marked.
const at = process.argv.indexOf("--compare");
if (at > 0) {
  const flag = (name, otherwise) => {
    const i = process.argv.indexOf(name);
    return i > 0 ? process.argv[i + 1] : otherwise;
  };
  const rounds = Number(flag("--rounds", 3));
  const only = flag("--only", "");
  const AB = resolve(ROOT, "target/ab");
  const run = (cmd, argv, opts = {}) => {
    const res = spawnSync(cmd, argv, {
      encoding: "utf8",
      maxBuffer: 1 << 28,
      env: BASE_ENV,
      ...opts,
    });
    if (res.status !== 0)
      throw new Error(`${cmd} ${argv.join(" ")}:\n${res.stderr.slice(0, 2000)}`);
    return res.stdout;
  };
  rmSync(AB, { recursive: true, force: true });
  for (const file of run("git", ["ls-files", "-co", "--exclude-standard"]).split("\n")) {
    if (file === "" || !existsSync(file)) continue;
    mkdirSync(dirname(join(AB, "b", file)), { recursive: true });
    copyFileSync(file, join(AB, "b", file));
  }
  cpSync(join(AB, "b"), join(AB, "a"), { recursive: true });
  const src = [
    "crates/globstar",
    "crates/globstar-walk",
    "packages/globstar",
    "packages/globstar-walk",
  ];
  for (const dir of src) rmSync(join(AB, "a", dir, "src"), { recursive: true });
  const tar = spawnSync("git", ["archive", process.argv[at + 1], ...src.map((d) => `${d}/src`)], {
    maxBuffer: 1 << 28,
  });
  if (tar.status !== 0) throw new Error(`git archive: ${tar.stderr.toString()}`);
  run("tar", ["-x", "-C", join(AB, "a")], { input: tar.stdout });

  // `(bench, the libraries it runs)`: globstar and a control.
  const RUST = [
    ["matcher_single", "(globstar|globset)"],
    ["matcher_multi", "(globstar|globset)"],
    ["matcher_dir", "globstar"],
    ["walker", "(globstar_walk|ignore)"],
  ];
  for (const side of ["a", "b"]) {
    const cwd = join(AB, side);
    process.stderr.write(`[compare] building side ${side}\n`);
    run("pnpm", ["install", "--filter", "bench...", "--prefer-offline", "--frozen-lockfile"], {
      cwd,
    });
    if (SKIP_RUST) continue;
    const env = { ...RUST_ENV, CARGO_TARGET_DIR: resolve(ROOT, RUST_ENV.CARGO_TARGET_DIR) };
    // Cargo names a workspace crate's build by its place in the workspace
    // and trusts mtimes, so without this the second side reuses the first
    // side's build of the crates under test.
    run("cargo", ["clean", "--release", "-p", "globstar", "-p", "globstar-walk"], { cwd, env });
    const argv = [
      "bench",
      "--no-run",
      "--message-format=json",
      ...RUST.flatMap(([b]) => ["--bench", b]),
    ];
    for (const line of run("cargo", argv, { cwd, env }).split("\n")) {
      const msg = line.startsWith("{") ? JSON.parse(line) : {};
      if (msg.reason !== "compiler-artifact" || !msg.executable) continue;
      mkdirSync(join(AB, "bin", side), { recursive: true });
      copyFileSync(msg.executable, join(AB, "bin", side, msg.target.name));
    }
  }

  const times = { a: {}, b: {} };
  const note = (side, bench, parsed) => {
    for (const [group, row] of Object.entries(parsed))
      for (const [lib, cell] of Object.entries(row))
        ((times[side][`${bench} ${group}`] ??= {})[lib] ??= []).push(timeToNs(cell));
  };
  for (let round = 0; round < rounds; round++) {
    for (const side of round % 2 ? ["b", "a"] : ["a", "b"]) {
      process.stderr.write(`[compare] round ${round + 1} of ${rounds}, side ${side}\n`);
      const cwd = join(AB, side);
      for (const [bench, libs] of SKIP_RUST ? [] : RUST) {
        const filter = `^[^/]*(?:${only})[^/]*/${libs}$`;
        const out = run(join(AB, "bin", side, bench), ["--bench", "--quick", filter], { cwd: AB });
        note(side, `rust ${bench}`, parseCriterion(out));
      }
      if (SKIP_JS) continue;
      for (const bench of ["matcher_single", "matcher_multi"]) {
        for (const lib of ["globstar", "picomatch"]) {
          const argv = ["--expose-gc", `packages/bench/benches/${bench}.js`, `--lib=${lib}`];
          note(side, `js ${bench}`, parseMitata(run("node", argv, { cwd })));
        }
      }
      const walker = run("node", ["--expose-gc", "packages/bench/benches/walker.js"], { cwd });
      note(side, "js walker", parseMitata(walker));
    }
  }

  const ours = (lib) => lib.startsWith("globstar");
  const geomean = (xs) => Math.exp(xs.reduce((s, x) => s + Math.log(x), 0) / xs.length);
  const sections = {};
  for (const [key, row] of Object.entries(times.b)) {
    if (!new RegExp(only).test(key)) continue;
    const [, bench, phase, label] = key.match(/^(\S+ \S+) (\w+?)[_:]\s*(.+)$/);
    for (const [lib, b] of Object.entries(row)) {
      const a = times.a[key]?.[lib];
      if (a)
        ((sections[`${bench} ${phase}`] ??= {})[label] ??= {})[lib] =
          Math.min(...b) / Math.min(...a);
    }
  }
  console.log(`B (this tree) over A (${process.argv[at + 1]}), fastest of ${rounds} rounds each`);
  for (const [section, rows] of Object.entries(sections)) {
    const cells = Object.values(rows);
    const libs = [...new Set(cells.flatMap(Object.keys))].sort((x, y) => ours(y) - ours(x));
    const noise = cells.flatMap((r) => libs.filter((l) => !ours(l) && r[l]).map((l) => r[l]));
    const far = Math.max(...noise.map((r) => Math.abs(Math.log(r))));
    const cell = (l, r) => {
      const mark = ours(l) && noise.length > 0 && Math.abs(Math.log(r)) > far ? "*" : " ";
      return `${r?.toFixed(3) ?? "—"}${mark}`.padStart(14);
    };
    const line = (label, of) =>
      console.log(`  ${label.padEnd(38)}${libs.map((l) => cell(l, of(l))).join("")}`);
    console.log(`\n${section.padEnd(40)}${libs.map((l) => l.padStart(14)).join("")}`);
    for (const [label, r] of Object.entries(rows)) line(label, (l) => r[l]);
    line("geomean", (l) => geomean(cells.flatMap((r) => r[l] ?? [])));
  }
  process.exit(0);
}

const rust = {};
const js = {};

if (!SKIP_RUST) {
  rust.matcherSingle = parseCriterion(
    step("rust matcher single", "cargo", ["bench", "--bench", "matcher_single", "--", "--quick"]),
  );
  rust.matcherMulti = parseCriterion(
    step("rust matcher multi", "cargo", ["bench", "--bench", "matcher_multi", "--", "--quick"]),
  );
  rust.matcherDir = parseCriterion(
    step("rust matcher dir", "cargo", ["bench", "--bench", "matcher_dir", "--", "--quick"]),
  );
  rust.walker = parseCriterion(
    step("rust walker", "cargo", [
      "bench",
      "-p",
      "globstar-walk",
      "--bench",
      "walker",
      "--",
      "--quick",
    ]),
  );
  // Through cargo, so a CARGO_TARGET_DIR build is the one that runs.
  const memory = (name, bin, hint, ...flags) =>
    parseTable(
      step(name, "cargo", [
        "run",
        "--release",
        "--quiet",
        "-p",
        "memory-check",
        "--bin",
        bin,
        "--",
        ...flags,
      ]),
      hint,
    );
  rust.singleMem = memory("rust single memory", "matcher-single-memory", "Pattern");
  rust.singlePeak = memory("rust single peak", "matcher-single-memory", "Pattern", "--peak");
  rust.multiMem = memory("rust multi memory", "matcher-multi-memory", "Pattern set");
  rust.multiPeak = memory("rust multi peak", "matcher-multi-memory", "Pattern set", "--peak");
}

if (!SKIP_JS) {
  // A process per library, so that no two share V8's feedback at the timed
  // call; their groups and table rows are merged.
  const perLib = (name, bench, hint, flags = [], args = []) => {
    const times = {};
    const table = {};
    for (const lib of ["globstar", "picomatch", "minimatch", "micromatch"]) {
      const raw = step(`${name} (${lib})`, "node", [
        "--expose-gc",
        ...flags,
        bench,
        `--lib=${lib}`,
        ...args,
      ]);
      for (const [group, row] of Object.entries(parseMitata(raw)))
        Object.assign((times[group] ??= {}), row);
      for (const [label, row] of Object.entries(parseTable(raw, hint)))
        Object.assign((table[label] ??= {}), row);
    }
    return { times, table };
  };
  const single = "packages/bench/benches/matcher_single.js";
  const multi = "packages/bench/benches/matcher_multi.js";
  ({ times: js.matcherSingle, table: js.singleMem } = perLib(
    "js matcher single",
    single,
    "Pattern  ",
  ));
  ({ times: js.matcherMulti, table: js.multiMem } = perLib(
    "js matcher multi",
    multi,
    "Pattern set",
  ));

  // Peak memory in processes of their own, whose young generation holds a
  // whole build so that no GC runs inside one; the timings above run
  // with V8's defaults.
  const peakFlags = ["--min-semi-space-size=64", "--max-semi-space-size=64"];
  js.singlePeak = perLib("js single peak", single, "Pattern  ", peakFlags, ["--peak"]).table;
  js.multiPeak = perLib("js multi peak", multi, "Pattern set", peakFlags, ["--peak"]).table;

  js.walker = parseMitata(
    step("js walker", "node", ["--expose-gc", "packages/bench/benches/walker.js"]),
  );
}

function table(headers, rows) {
  if (rows.length === 0) return "_(no data)_";
  const sep = headers.map(() => "---").join(" | ");
  const head = headers.join(" | ");
  const body = rows.map((r) => `| ${r.join(" | ")} |`).join("\n");
  return `| ${head} |\n| ${sep} |\n${body}`;
}

const missingCells = [];

// One table over several sources (the Rust and the JS side), joined on
// `rowLabels`. A source is `{ data, rowKey, libCols, cellOpts }`:
// `rowKey(label)` is the parser's group key, `libCols` is
// `[[displayName, lookupKey], …]`, `cellOpts` goes to `formatCell`.
function combinedTable(rowLabelHeader, rowLabels, sources) {
  const headers = [rowLabelHeader, ...sources.flatMap((s) => s.libCols.map((c) => c[0]))];
  const rows = rowLabels.map((label) => {
    const cells = sources.flatMap((src) => {
      const groupKey = src.rowKey(label);
      const group = src.data[groupKey] ?? {};
      return src.libCols.map(([name, key]) => {
        // A library that threw in mitata leaves no number, not a failed
        // step: the hole fails the run rather than print "—".
        if (group[key] === undefined) missingCells.push(`${label} / ${name}`);
        return formatCell(group[key] ?? "—", src.cellOpts ?? {});
      });
    });
    return [label, ...cells];
  });
  return table(headers, rows);
}

const empty = {};

// The six matcher tables of one runtime. `batched`: the bench times the
// whole batch of paths or directories per iteration, and the cells are
// brought onto a per-call basis. `dir`: where the
// directory rows are, when a bench of their own times them.
function matcherTables(data, mem, peak, key, cols, opts = {}) {
  const { match = cols, batched = false, dir = data } = opts;
  const src = (d, rowKey, libCols, cellOpts) => ({ data: d ?? empty, rowKey, libCols, cellOpts });
  const perCall = (batch) => (batched ? { divideBy: batch.length } : undefined);
  return {
    build: src(data, (l) => key("build", l), cols),
    compile: src(data, (l) => key("compile", l), cols),
    match: src(data, (l) => key("match", l), match, perCall(PATHS)),
    // No other library has the call: globstar's column alone.
    dir: src(dir, (l) => key("dir", l), cols.slice(0, 1), perCall(DIRS)),
    mem: src(mem, (l) => l, cols, { isMem: true }),
    peak: src(peak, (l) => l, cols, { isMem: true }),
  };
}
const libCols = (runtime, names) => names.map((n) => [`${n} (${runtime})`, n]);
const RUST_COLS = libCols("Rust", ["globstar", "globset", "wax"]);
const RUST_MATCH_COLS = libCols("Rust", ["globstar", "globset", "wax", "fast_glob"]);
const JS_COLS = libCols("JS", ["globstar", "picomatch", "minimatch", "micromatch"]);
const rustKey = (phase, l) => `${phase}_${l}`;
const jsKey = (phase, l) => `${phase}: ${l}`;
const rustOpts = { match: RUST_MATCH_COLS, batched: true, dir: rust.matcherDir };

const rustSingle = matcherTables(
  rust.matcherSingle,
  rust.singleMem,
  rust.singlePeak,
  rustKey,
  RUST_COLS,
  rustOpts,
);
const jsOpts = { batched: true };
const jsSingle = matcherTables(
  js.matcherSingle,
  js.singleMem,
  js.singlePeak,
  jsKey,
  JS_COLS,
  jsOpts,
);
const rustMulti = matcherTables(
  rust.matcherMulti,
  rust.multiMem,
  rust.multiPeak,
  rustKey,
  RUST_COLS,
  rustOpts,
);
const jsMulti = matcherTables(js.matcherMulti, js.multiMem, js.multiPeak, jsKey, JS_COLS, jsOpts);

const rustWalker = {
  data: rust.walker ?? empty,
  rowKey: (l) => `walk_${l}`,
  libCols: [
    ["globstar-walk (Rust)", "globstar_walk"],
    ["globwalk (Rust)", "globwalk"],
    ["ignore (Rust)", "ignore"],
  ],
};

const jsWalker = {
  data: js.walker ?? empty,
  rowKey: (l) => `walk_${l}`,
  libCols: [
    ["globstar (JS)", "globstar"],
    ["fast-glob (JS)", "fast-glob"],
    ["globby (JS)", "globby"],
    ["tinyglobby (JS)", "tinyglobby"],
  ],
};

const sections = [];

const lock = readFileSync(resolve(ROOT, "Cargo.lock"), "utf8");
const crate = (name) =>
  `${name} ${new RegExp(`name = "${name}"\\nversion = "([^"]+)"`).exec(lock)?.[1] ?? "?"}`;
const npm = (name) => {
  const pkg = resolve(ROOT, "packages/bench/node_modules", name, "package.json");
  return `${name} ${JSON.parse(readFileSync(pkg, "utf8")).version}`;
};
const RUST_LIBS = ["globset", "wax", "fast-glob", "globwalk", "ignore", "criterion"];
const JS_LIBS = ["picomatch", "minimatch", "micromatch", "fast-glob", "globby", "tinyglobby"];

sections.push(`# Benchmarks

Generated by \`node scripts/bench.mjs\` on ${new Date().toISOString().slice(0, 19)} at ${HEAD}${DIRTY},
on ${os.cpus()[0]?.model.trim() ?? "?"} (${os.type()} ${os.release()} ${os.arch()}), with
${sh("rustc", ["-V"])} and Node ${process.version}; load average ${LOAD_AT_START} at the start
and ${os.loadavg()[0].toFixed(2)} at the end. Rust: ${RUST_LIBS.map(crate).join(", ")}. JS:
${[...JS_LIBS, "mitata"].map(npm).join(", ")}.

Build, build + first non-match, match, directory match, memory and peak
memory tables for both single- and multi-pattern matchers, plus
end-to-end walker timings. Rust and JS columns share each table — every row exercises the
**same pattern and match input on both runtimes**. Numbers are means:
criterion's estimate from a \`--quick\` run (Rust) and mitata's
\`avg\` (JS). No spread is shown: between two runs a Rust cell moves by up
to about 7% and a JS cell by up to about 15%, so a smaller gap is noise;
use them for relative comparison, not absolute SLOs. The
Rust binaries are built with every function 64-byte aligned and every
jump target 32-byte aligned, so code placement does not move the
shortest rows between builds.

> **Same answers.** Every library runs with \`dot: true\` (globstar's
> default), and each bench checks that all of them give the same answer
> on every row, for the ${PATHS.length} match paths and the one path no row matches
> (Rust before the timing, JS after it, so that the check's calls leave
> nothing in V8's feedback). They differ on forms these paths do not
> hold: wax, picomatch and micromatch also match \`dir\` itself with
> \`dir/**\`, the JS libraries read \`./x\` and \`a/./b\` otherwise, and
> minimatch \`//\` and a trailing \`/\`.

> **One JS library per process.** The JS matcher benches run once per
> library, so the timed call meets one library's matchers only and V8
> may inline them, as in a program that uses that library.

> **Build cells** time building a matcher for the pattern, and nothing
> else: what a library does before its first match. On the JS side each
> iteration gets patterns not seen before, since V8 caches a RegExp by
> its source: one short literal tag, the same in every member of a set,
> after the last literal byte outside a class, so that the matcher built
> has the row's shape.

> **Build + first non-match cells** time that build plus the matcher's
> first call: the regex-based libraries compile their regex or build
> their search cache (globset, wax) only then, so this is what a one-shot
> use pays. V8 makes a regex's bytecode on its first run and its native
> code on the second, and that second step is in no cell: for picomatch
> it costs about as much again as this one. The call is on a path no row
> matches, so a list matched one member at a time runs every member
> instead of stopping at a hit.

> **Memory cells** count what a matcher keeps once it has matched
> every bench path: JS from up to 1,000 distinct patterns of the row's
> shape per trial (fewer for a wide union, so the regex libraries'
> RegExps fit V8's code space); Rust from the allocator's count around
> the build and those matches.

> **Peak memory cells** count the most one build holds at once, from
> its start through its matches of every bench path, scratch included.
> Rust: the allocator's high-water mark (a \`realloc\` counts as its
> change in size). JS: the heap's growth across the build and those
> matches, in a process whose young generation holds a whole build so
> that no GC runs in between (checked; a trial a GC cut into runs
> again). With nothing given back, every byte allocated counts, garbage
> too: the most the heap reaches before a GC, an upper bound on what is
> live at once, where Rust's is exact. Each cell is the median of 9
> builds, the JS ones once the code is warm.

> **Match cell semantics.** Criterion and mitata both time the full
> ${PATHS.length}-path batch per iteration, and the orchestrator divides by
> ${PATHS.length}, so every \`match\` cell is the time of one call.

> **Directory match cells** time \`match_dir\` / \`matchDir\` on the
> ${DIRS.length} directories above the match input, on the same per-call basis:
> what a walker asks on its way to those files. No other library of
> these tables has the call, so the columns are globstar's alone; the
> rows are here because the directory answer runs code the match rows
> do not.
`);

sections.push(`## Test corpus

### Single-pattern test cases

| Row | Pattern | What it tests |
|---|---|---|
| \`literal\` | \`src/main.rs\` | pure byte-equality, no metacharacters |
| \`simple-wildcard\` | \`src/*.ts\` | one segment-local \`*\` |
| \`globstar\` | \`src/**/*.ts\` | \`**\` + segment wildcard |
| \`brace-suffix\` | \`**/*.{ts,tsx,js,jsx}\` | \`**\` + 4-way brace alternation |
| \`reject-prefilter\` | \`**/*.md\` | \`**\` + suffix-anchored prefilter (rejects most paths) |
| \`class-anychar\` | \`src/**/n*d[k-m]e?txt\` | character class + multiple wildcards |
| \`brace-anychar\` | \`src/**/{tob,crazy}/?*.{png,txt}\` | brace + \`?*\` + brace suffix |

### Multi-pattern test sets

| Set | Patterns |
|---|---|
| \`solo-globstar\` | \`["**/*.ts"]\` (degenerate union of one) |
| \`brace-equiv-4\` | 4 ext variants: \`**/*.{ts,tsx,js,jsx}\` written as separate patterns |
| \`brace-equiv-8\` | 8 ext variants |
| \`mixed-roots\` | \`["src/**/*.ts", "tests/**/*.ts", "lib/**/*.js"]\` (different roots) |
| \`huge-set-pos\` | 10 positives spanning roots / extensions |
| \`ignore-list-40\` | 40 ignore entries of unlike shapes (\`fixtures/bench/ignore-list.txt\`) |
| \`file-list-100\` | 100 literal files over 10 folders (\`src/<area>/mod_<i>.ts\`): literal paths, kept as one sorted set and answered by one search |
| \`gitignore-89\` | a project's .gitignore as globs (\`fixtures/bench/gitignore-list.txt\`): 89 directories, extensions and file names anywhere plus a few rooted entries; the like shapes merge into one chain each |
| \`infix-dirs-100\` | \`**/*<i>*/**\` for i = 0..99 (\`fixtures/bench/infix-list.txt\`): a folder name with the number anywhere; each infix member costs globstar its own pass, and past the chains a union keeps, the match runs the NFA alone |
| \`global-586\` | a global .gitignore as globs (\`fixtures/bench/gitignore-global.txt\`, from alafourcadev/ultimate-gitignore): 533 file names, extensions and directories anywhere and 53 rooted entries |
| \`openssl-500\` | openssl's .gitignore as globs (\`fixtures/bench/gitignore-openssl.txt\`): 456 rooted entries, 436 of them literal paths, and 44 anywhere |
| \`joomla-705\` | the Joomla template of github/gitignore as globs (\`fixtures/bench/gitignore-joomla.txt\`): 705 rooted entries, 446 literal paths and 258 folders' children (\`dir/*\`) |
| \`all-cases\` | every pattern of this bench but \`infix-dirs-100\` and the three real .gitignore sets in one union, each once — the widest, most mixed set, and the shape where a per-member matcher loses to a DFA |

Each library matches a set the way it offers to: globstar through
\`Glob::union\` / \`globstar(list)\`, globset through one \`GlobSet\`, wax
through \`wax::any\`, picomatch and micromatch through their list form
(their matcher tries the members in order and stops at the first hit).
minimatch and the fast-glob crate have no list form, so their columns loop
one single-pattern matcher per member the same way, as a caller would.
micromatch's matcher is picomatch's: its column is picomatch 2.3.2, the
version micromatch 4 depends on.

Three libraries are left out. Node's \`path.matchesGlob\` and \`fs.glob\`
take no \`dot\` option, so they cannot answer with \`dot: true\` (\`.env\`
is a bench path); the Rust \`glob\` crate has no braces and no set form.

wax compiles the whole set into one regex and matches it with a lazy DFA:
its match cost is flat in the member count, and it pays for that at build
and in memory, many times globstar's on these sets. globstar matches a
set through its chains or its NFA, whose cost grows with the members, so
on the widest mixed set (\`ignore-list-40\`) wax's match is the faster
one, and on \`infix-dirs-100\`, where every member is a pass of its own,
globset's and wax's are faster by two orders of magnitude. Its \`file-list-100\` match is a length check: the regex crate
rejects a path shorter or longer than any match can be, and no bench
path is as long as a member (15–20 bytes).

### Match input — ${PATHS.length} paths (identical on both runtimes)

\`\`\`
${PATHS.join("\n")}
\`\`\`

### Directory input — ${DIRS.length} directories (the ones above the match input)

\`\`\`
${DIRS.join("\n")}
\`\`\`

### Walker tree shapes

Walker rows are labeled \`<scale>_<pattern-set>\`. Two temp-dir trees
are built once and kept between runs, with identical shape on both sides
and three files under dot folders; a tree whose files are not all there
is built again. Before timing, each walker must find what globstar's
matcher picks from the tree's own file list.

The walkers differ in ways the times hold: the Rust ones read one folder
at a time, while \`@globstar/walk\` keeps every folder it has found in
flight on Node's thread pool (over a hundred reads at once on the large
tree); JS globstar returns absolute paths and fast-glob, globby and
tinyglobby relative ones; globstar-walk follows symlinks (its default)
and globwalk and ignore do not, though the trees hold none.

| Scale | ~Files | Generator parameters (\`packages/bench/benches/walker.js\`) |
|---|---|---|
| \`small\` | ~120 | 1 area × 5 modules × 1 sub; 5 tests; 5 pkgs × 5 files; 10 dist chunks |
| \`large\` | ~25,000 | 5 areas × 50 modules × 10 subs; 200 tests; 200 pkgs × 30 files; 500 dist chunks |

Four pattern sets per scale. \`multi-small\` (4 extensions anywhere) and
\`multi-huge\` (10 patterns, three of them anywhere) leave no folder to
skip, so every walker reads the whole tree; \`rooted\`
(\`src/**/*.ts\`, \`tests/**/*.ts\`) lets a walker start in the two
folders, and \`ignore\` (\`**/*.ts\`, \`**/*.js\` without
\`**/node_modules/**\` and \`dist/**\`) lets it pass over the two folders
the ignore list covers. The ignore list goes to each walker's own option,
or as \`!\` patterns to globwalk and ignore, which take it that way.
`);

sections.push(`## Single-pattern matcher

### Build (per matcher)

${combinedTable("Pattern", SINGLE_PATTERNS, [rustSingle.build, jsSingle.build])}

### Build + first non-match

${combinedTable("Pattern", SINGLE_PATTERNS, [rustSingle.compile, jsSingle.compile])}

### Match (per call)

${combinedTable("Pattern", SINGLE_PATTERNS, [rustSingle.match, jsSingle.match])}

### Directory match (per call)

${combinedTable("Pattern", SINGLE_PATTERNS, [rustSingle.dir, jsSingle.dir])}

### Memory (KB / matcher)

${combinedTable("Pattern", SINGLE_PATTERNS, [rustSingle.mem, jsSingle.mem])}

### Peak memory (KB / build)

${combinedTable("Pattern", SINGLE_PATTERNS, [rustSingle.peak, jsSingle.peak])}
`);

sections.push(`## Multi-pattern matcher

### Build (per matcher)

${combinedTable("Set", MULTI_SETS, [rustMulti.build, jsMulti.build])}

### Build + first non-match

${combinedTable("Set", MULTI_SETS, [rustMulti.compile, jsMulti.compile])}

### Match (per call)

${combinedTable("Set", MULTI_SETS, [rustMulti.match, jsMulti.match])}

### Directory match (per call)

${combinedTable("Set", MULTI_SETS, [rustMulti.dir, jsMulti.dir])}

### Memory (KB / matcher)

${combinedTable("Set", MULTI_SETS, [rustMulti.mem, jsMulti.mem])}

### Peak memory (KB / build)

${combinedTable("Set", MULTI_SETS, [rustMulti.peak, jsMulti.peak])}
`);

sections.push(`## Walker (end-to-end)

${combinedTable("Tree × patterns", WALKER_LABELS, [rustWalker, jsWalker])}
`);

const report = sections.join("\n");
if (missingCells.length > 0 && !(SKIP_RUST || SKIP_JS)) {
  process.stderr.write(`\n[bench] no number for: ${missingCells.join(", ")}\n`);
  failed = true;
}
if (failed) {
  process.stderr.write("\n[bench] a step failed; BENCHMARKS.md not written\n");
  process.exit(1);
}
// Half a run is for reading, not for the committed report.
if (SKIP_RUST || SKIP_JS) {
  process.stdout.write(report);
} else {
  writeFileSync(resolve(ROOT, "BENCHMARKS.md"), report);
  process.stderr.write(`\n[bench] wrote ${resolve(ROOT, "BENCHMARKS.md")}\n`);
}
