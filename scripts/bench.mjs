#!/usr/bin/env node
// Writes BENCHMARKS.md: globstar against other glob libraries, with the
// Rust and JS columns side by side. The matchers get five tables (build,
// build + first non-match, match, memory, peak memory), once for single
// patterns and once for sets. The walkers get one.
//
//   node scripts/bench.mjs              # full run (~6.5 min on Apple Silicon)
//   node scripts/bench.mjs --skip-rust  # JS only, to stdout
//   node scripts/bench.mjs --skip-js    # Rust only, to stdout
//   node scripts/bench.mjs --compare <rev> [--rounds 3] [--only <regex>]
//                                       # this tree against <rev>, to stdout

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
import { PATHS, PATTERNS, PATTERN_SETS } from "../packages/bench/benches/shared.js";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
process.chdir(ROOT);

const args = new Set(process.argv.slice(2));
const SKIP_RUST = args.has("--skip-rust");
const SKIP_JS = args.has("--skip-js");

// The state of the tree and the machine's load, before the run changes them.
const sh = (cmd, argv) => spawnSync(cmd, argv, { encoding: "utf8" }).stdout?.trim() ?? "?";
const HEAD = sh("git", ["rev-parse", "--short", "HEAD"]);
const DIRTY = sh("git", ["status", "--porcelain"]) === "" ? "" : "-dirty";
const LOAD_AT_START = os.loadavg()[0].toFixed(2);

// Every step gets these variables and no others: the size of the
// environment moves the stack, and the timings with it.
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

// Functions start on 64-byte boundaries and jump targets on 32-byte ones.
// Without this, code placement alone moved a 2 ns row 1.7× between builds
// that ran the same instructions.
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

// mitata marks a row with `!` when it takes about as long as an empty loop.
// Such a time says nothing, so the run fails.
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

// The memory table in a step's output. Its header line starts with
// "Pattern", and its cells are split on `|` or on runs of spaces.
function parseTable(text) {
  const split = (line) =>
    (line.includes("|") ? line.split(/\s*\|\s*/) : line.split(/\s{2,}/))
      .map((c) => c.trim())
      .filter(Boolean);
  const lines = text.split("\n").map((l) => l.trimEnd());
  const out = {};
  let cols = null;
  for (const line of lines) {
    if (!line.trim()) continue;
    if (line.startsWith("Pattern") && cols === null) {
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
  // The Rust memory tools print a bare number of bytes, the JS ones `424 B`.
  if (/^\d+$/.test(val) && opts.isMem) return bytesToKb(parseInt(val, 10));
  const m = val.match(/^([\d.]+)\s*B$/);
  if (m) return bytesToKb(parseFloat(m[1]));
  return val;
}

function bytesToKb(bytes) {
  return `${(bytes / 1024).toFixed(2)} KB`;
}

// `--compare <rev>`: side A is this tree with the four `src/` folders of
// <rev>, side B is this tree, so both run the same bench code. The sides
// take turns, and each round swaps which one goes first. A cell is B's
// fastest time over A's. The other library of a bench runs the same code on
// both sides, so its cells show the noise: a globstar cell is marked when
// it is further from 1 than all of those in its section.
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

  // Each bench with the libraries it runs: globstar and one other, or
  // globstar alone where no other library has the call.
  const RUST = [
    ["matcher_single", "(globstar|globset)"],
    ["matcher_multi", "(globstar|globset)"],
    ["matcher_dir", "globstar"],
    ["walker", "(globstar_walk|ignore)"],
  ];
  for (const side of ["a", "b"]) {
    const cwd = join(AB, side);
    process.stderr.write(`[compare] building side ${side}\n`);
    if (!SKIP_JS) {
      const argv = ["install", "--filter", "bench...", "--prefer-offline", "--frozen-lockfile"];
      run("pnpm", argv, { cwd });
    }
    if (SKIP_RUST) continue;
    const env = { ...RUST_ENV, CARGO_TARGET_DIR: resolve(ROOT, RUST_ENV.CARGO_TARGET_DIR) };
    // Both sides build into one target folder, where Cargo tells a crate's
    // builds apart by its place in the workspace and its file times. Without
    // this, side B could reuse side A's build.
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
          const file = `packages/bench/benches/${bench}.js`;
          const argv = ["--expose-gc", file, `--lib=${lib}`, "--compare", `--only=${only}`];
          note(side, `js ${bench}`, parseMitata(run("node", argv, { cwd })));
        }
      }
      const argv = ["--expose-gc", "packages/bench/benches/walker.js", `--only=${only}`];
      const walker = run("node", argv, { cwd });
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
  // Run through cargo, which finds the binary in CARGO_TARGET_DIR.
  const memory = (name, bin, ...flags) =>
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
    );
  rust.singleMem = memory("rust single memory", "matcher-single-memory");
  rust.singlePeak = memory("rust single peak", "matcher-single-memory", "--peak");
  rust.multiMem = memory("rust multi memory", "matcher-multi-memory");
  rust.multiPeak = memory("rust multi peak", "matcher-multi-memory", "--peak");
}

if (!SKIP_JS) {
  // One process per library, so that no two share V8's type feedback at the
  // timed call. The results are merged.
  const perLib = (name, bench, flags = [], args = []) => {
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
      for (const [label, row] of Object.entries(parseTable(raw)))
        Object.assign((table[label] ??= {}), row);
    }
    return { times, table };
  };
  const single = "packages/bench/benches/matcher_single.js";
  const multi = "packages/bench/benches/matcher_multi.js";
  ({ times: js.matcherSingle, table: js.singleMem } = perLib("js matcher single", single));
  ({ times: js.matcherMulti, table: js.multiMem } = perLib("js matcher multi", multi));

  // Peak memory gets its own processes, with a young generation that holds
  // a whole build, so that no GC runs inside one. The timings above run with
  // V8's defaults.
  const peakFlags = ["--min-semi-space-size=64", "--max-semi-space-size=64"];
  js.singlePeak = perLib("js single peak", single, peakFlags, ["--peak"]).table;
  js.multiPeak = perLib("js multi peak", multi, peakFlags, ["--peak"]).table;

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

// One table from several sources, the Rust side and the JS side. A source is
// `{ data, rowKey, libCols, cellOpts }`: `rowKey(label)` finds a row in
// `data`, `libCols` is `[[column title, library key], …]`, and `cellOpts`
// goes to `formatCell`.
function combinedTable(rowLabelHeader, rowLabels, sources) {
  const headers = [rowLabelHeader, ...sources.flatMap((s) => s.libCols.map((c) => c[0]))];
  const rows = rowLabels.map((label) => {
    const cells = sources.flatMap((src) => {
      const groupKey = src.rowKey(label);
      const group = src.data[groupKey] ?? {};
      return src.libCols.map(([name, key]) => {
        // A library that throws inside mitata leaves no number, and its step
        // still passes. The missing cell then fails the run.
        if (group[key] === undefined) missingCells.push(`${label} / ${name}`);
        return formatCell(group[key] ?? "—", src.cellOpts ?? {});
      });
    });
    return [label, ...cells];
  });
  return table(headers, rows);
}

const empty = {};

// The five matcher tables of one runtime. A match iteration runs every path,
// so its time is divided by their number.
function matcherTables(data, mem, peak, key, cols, match = cols) {
  const src = (d, rowKey, libCols, cellOpts) => ({ data: d ?? empty, rowKey, libCols, cellOpts });
  return {
    build: src(data, (l) => key("build", l), cols),
    compile: src(data, (l) => key("compile", l), cols),
    match: src(data, (l) => key("match", l), match, { divideBy: PATHS.length }),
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

const rustSingle = matcherTables(
  rust.matcherSingle,
  rust.singleMem,
  rust.singlePeak,
  rustKey,
  RUST_COLS,
  RUST_MATCH_COLS,
);
const jsSingle = matcherTables(js.matcherSingle, js.singleMem, js.singlePeak, jsKey, JS_COLS);
const rustMulti = matcherTables(
  rust.matcherMulti,
  rust.multiMem,
  rust.multiPeak,
  rustKey,
  RUST_COLS,
  RUST_MATCH_COLS,
);
const jsMulti = matcherTables(js.matcherMulti, js.multiMem, js.multiPeak, jsKey, JS_COLS);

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

Five tables for single patterns and five for pattern sets (build, build +
first non-match, match, memory and peak memory), then end-to-end walker
times. Every row runs the same patterns on the same paths in Rust and in
JavaScript, so its Rust and JS cells measure the same work.

Each time is a mean: criterion's estimate from a \`--quick\` run in Rust,
mitata's \`avg\` in JS. Between two runs a Rust cell moves by up to about 7%
and a JS cell by up to about 15%, so a smaller gap is noise. Read the
tables as a comparison, not as absolute times. The Rust benches are built
with every function aligned to 64 bytes and every jump target to 32 bytes,
so that code placement does not move the shortest rows between builds.

> **Same answers.** Every library matches names that start with a dot
> (\`dot: true\` where it has the option). Each bench checks that all
> libraries give the same answer on every row, for the ${PATHS.length} match paths and
> for one path no row matches. Rust checks before the timing and JS after
> it, so that the check's calls do not change what V8 has learned. Outside
> these paths the libraries do differ, for example on whether \`dir/**\`
> matches \`dir\` itself.

> **One JS library per process.** Each JS library's matcher benches run in
> a process of their own, so V8 meets only that library's code at the timed
> call, as in a program that uses only that library. The rows of one
> library share that process, so a JS cell also depends on the rows timed
> before it. Timed alone, globstar's single-pattern match cells come out
> up to a third lower, picomatch's and micromatch's up to a sixth, and
> minimatch's barely move.

> **Build** times building a matcher from the pattern, and nothing else.
> V8 caches a RegExp by its source, so on the JS side each build gets a
> pattern it has not seen: a short tag after the last literal character
> outside a class, the same tag in every member of a set, so that the
> pattern keeps its shape. That is what a program pays once for each
> pattern. A program that builds the same pattern again hits V8's cache,
> and picomatch's build + first non-match then runs 3 to 27 times faster.
> globstar keeps no such cache, and gets at most about twice as fast.

> **Build + first non-match** adds the matcher's first call. globset and
> wax build their search cache on that call, and V8 compiles a regex to
> bytecode on its first run, so this is what a one-shot use pays. V8
> compiles the regex to native code on its second run, which no cell
> includes: for picomatch that step costs about as much again. The call is
> on a path no row matches, so a list that tries one member at a time runs
> them all.

> **Match** times one call. Each iteration matches all ${PATHS.length} paths, and the
> cell is that time divided by ${PATHS.length}.

> **Memory** is what a matcher keeps once it has matched every bench path.
> Rust counts the heap bytes still allocated after the build and those
> matches, plus the matcher's own size, the median of 9 builds. JS divides
> the heap's growth over up to 1,000 builds of the row by their number, the
> median of 3 trials. Large sets get fewer builds, so that the regex
> libraries' compiled code fits in V8's code space.

> **Peak memory** is the most one build holds at once, from its start
> through its matches of every bench path, scratch included, the median of
> 9 builds. Rust reads the allocator's high-water mark, which is exact. JS
> reads the heap's growth over the build and its matches, after warm-up
> runs, in a process whose young generation is large enough that no GC runs
> in between (checked, and a run a GC cuts into is repeated). With no GC,
> garbage counts too, so the JS number is an upper bound.
`);

sections.push(`## Test corpus

### Single patterns

| Row | Pattern | What it tests |
|---|---|---|
| \`literal\` | \`src/main.rs\` | no wildcard |
| \`simple-wildcard\` | \`src/*.ts\` | one \`*\` |
| \`globstar\` | \`src/**/*.ts\` | \`**\` and \`*\` |
| \`brace-suffix\` | \`**/*.{ts,tsx,js,jsx}\` | \`**\` and a brace of four extensions |
| \`reject-prefilter\` | \`**/*.md\` | \`**\` and an extension no bench path has |
| \`class-anychar\` | \`src/**/n*d[k-m]e?txt\` | a class, \`?\` and several \`*\` |
| \`brace-anychar\` | \`src/**/{tob,crazy}/?*.{png,txt}\` | two braces, \`?\` and \`*\` |

### Pattern sets

| Set | Patterns |
|---|---|
| \`solo-globstar\` | \`**/*.ts\` alone |
| \`brace-equiv-4\` | \`**/*.ts\`, \`**/*.tsx\`, \`**/*.js\`, \`**/*.jsx\`: the expansions of \`**/*.{ts,tsx,js,jsx}\` as separate patterns |
| \`brace-equiv-8\` | the same with 8 extensions |
| \`mixed-roots\` | \`src/**/*.ts\`, \`tests/**/*.ts\`, \`lib/**/*.js\` |
| \`huge-set-pos\` | 10 patterns over several folders and extensions |
| \`ignore-list-40\` | 40 ignore entries of different shapes (\`fixtures/bench/ignore-list.txt\`) |
| \`file-list-100\` | 100 file paths with no wildcard, \`src/<area>/mod_<i>.ts\` over 10 folders (\`fixtures/bench/file-list.txt\`) |
| \`gitignore-89\` | a project's .gitignore as globs (\`fixtures/bench/gitignore-list.txt\`): 79 entries that match at any depth (folders, extensions, file names) and 10 rooted ones |
| \`infix-dirs-100\` | \`**/*<i>*/**\` for i = 0..99 (\`fixtures/bench/infix-list.txt\`): a folder whose name holds the number |
| \`global-586\` | a global .gitignore as globs (\`fixtures/bench/gitignore-global.txt\`, from alafourcadev/ultimate-gitignore): 533 entries at any depth and 53 rooted ones |
| \`openssl-500\` | openssl's .gitignore as globs (\`fixtures/bench/gitignore-openssl.txt\`): 456 rooted entries, 436 of them file paths with no wildcard, and 44 at any depth |
| \`joomla-705\` | the Joomla template of github/gitignore as globs (\`fixtures/bench/gitignore-joomla.txt\`): 705 rooted entries, 446 of them file paths with no wildcard and 258 a folder's children (\`dir/*\`) |
| \`all-cases\` | the single patterns and every set from \`solo-globstar\` to \`gitignore-89\` in one union, each pattern once |

Each library matches a set through its own set API: globstar through
\`Glob::union\` and \`globstar(list)\`, globset through one \`GlobSet\`, wax
through \`wax::any\`, picomatch and micromatch through their list form,
which tries the members in order and stops at the first match. minimatch
and the fast-glob crate have no set API, so their columns try one matcher
per member in the same way. micromatch matches through picomatch 2.3.2,
the version micromatch 4 depends on.

Three libraries are left out. Node's \`path.matchesGlob\` and \`fs.glob\` have
no \`dot\` option, so they cannot give the same answers (\`.env\` is a bench
path). The Rust \`glob\` crate has no braces and no set API.

wax compiles a whole set into one regex. Its match time stays flat as the
set grows, and it pays for that at build time and in memory, many times
globstar's on these sets. globstar's match time grows with the set, so on
the large mixed sets (\`ignore-list-40\`, \`all-cases\` and the four
.gitignore sets) wax matches faster. On \`infix-dirs-100\` wax's match is a
little faster than globstar's and globset's a little slower. On
\`file-list-100\` wax only checks the path's length: the regex crate rejects
a path shorter or longer than any match can be, and no bench path is as
long as a member (15 to 20 bytes).

### Match paths

The ${PATHS.length} paths every match row answers, the same in both runtimes:

\`\`\`
${PATHS.join("\n")}
\`\`\`

### Walker trees

A walker row is named \`<scale>_<pattern set>\`. Each runtime builds two
trees of the same shape in the temp folder and keeps them between runs. A
tree with a missing file is built again. Three files sit under dot folders.

| Scale | Files | Generator parameters (\`packages/bench/benches/walker.js\`) |
|---|---|---|
| \`small\` | 123 | 1 area × 5 modules × 1 sub-folder, 5 tests, 5 packages × 5 files, 10 dist chunks |
| \`large\` | 24,403 | 5 areas × 50 modules × 10 sub-folders, 200 tests, 200 packages × 30 files, 500 dist chunks |

Four pattern sets per scale:

- \`multi-small\`: 4 extensions at any depth.
- \`multi-huge\`: 10 patterns, 3 of them at any depth.
- \`rooted\`: \`src/**/*.ts\` and \`tests/**/*.ts\`.
- \`ignore\`: \`**/*.ts\` and \`**/*.js\`, with \`**/node_modules/**\` and
  \`dist/**\` ignored.

With \`multi-small\` and \`multi-huge\` every walker reads the whole tree. With
\`rooted\` a walker can start in the two folders, and with \`ignore\` it can
skip the two ignored ones.

Before the timing, each walker's list of files is checked against the
files globstar's matcher picks from the tree's own list.

The Rust walkers read one folder at a time. \`@globstar/walk\` starts a read
for every folder as soon as it finds it, and Node's thread pool runs them.
`);

sections.push(`## Single-pattern matcher

### Build (per matcher)

${combinedTable("Pattern", SINGLE_PATTERNS, [rustSingle.build, jsSingle.build])}

### Build + first non-match

${combinedTable("Pattern", SINGLE_PATTERNS, [rustSingle.compile, jsSingle.compile])}

### Match (per call)

${combinedTable("Pattern", SINGLE_PATTERNS, [rustSingle.match, jsSingle.match])}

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
// A run of one side is for reading, not for the committed report.
if (SKIP_RUST || SKIP_JS) {
  process.stdout.write(report);
} else {
  writeFileSync(resolve(ROOT, "BENCHMARKS.md"), report);
  process.stderr.write(`\n[bench] wrote ${resolve(ROOT, "BENCHMARKS.md")}\n`);
}
