#!/usr/bin/env node
// The corpora (`fixtures/corpus/`, and `fixtures/ecosystem/` for single)
// on both runtimes: `single` and `multi` through the public API and the
// NFA alone (`force_nfa` / `__engine: "nfa"`), `dir` and `mdir` through
// `match_dir`. Nothing is skipped. Rust runs `cargo test --test corpus --
// --nocapture` and its `corpus=… engine=… pass=N fail=N` lines are read;
// JS runs inline.
//
//   node scripts/verify.mjs              # full
//   node scripts/verify.mjs --skip-rust  # JS only
//   node scripts/verify.mjs --skip-js    # Rust only

import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
process.chdir(ROOT);

const args = new Set(process.argv.slice(2));
const SKIP_RUST = args.has("--skip-rust");
const SKIP_JS = args.has("--skip-js");
for (const a of args) {
  if (a !== "--skip-rust" && a !== "--skip-js") {
    console.error(`unknown argument ${a}`);
    process.exit(2);
  }
}
if (SKIP_RUST && SKIP_JS) {
  console.error("--skip-rust and --skip-js together verify nothing");
  process.exit(2);
}

const FIXTURES_DIR = resolve(ROOT, "fixtures");

// The ecosystem corpus was recorded on POSIX, so Windows skips it.
const SINGLE_FILES = [
  "corpus/corpus.txt",
  "corpus/corpus-realworld.txt",
  "corpus/corpus-utf8.txt",
  "corpus/corpus-absolute.txt",
  "corpus/corpus-case.txt",
  "corpus/corpus-class.txt",
  "corpus/corpus-comprehensive.txt",
  "corpus/corpus-err.txt",
  process.platform === "win32" ? "corpus/corpus-windows.txt" : "corpus/corpus-unix.txt",
  ...(process.platform === "win32"
    ? []
    : ["js", "rust"].flatMap((side) =>
        readdirSync(join(FIXTURES_DIR, "ecosystem", side))
          .filter((name) => name.endsWith(".txt"))
          .sort()
          .map((name) => `ecosystem/${side}/${name}`),
      )),
];

// A field as it is, except that a tab is `⇥` and a newline `⏎`.
const decode = (s) => s.replaceAll("⇥", "\t").replaceAll("⏎", "\n");

// `dot=` and `case_insensitive=`, each `true` or `false`; anything else
// stops the run.
function parseFlags(s, defaultDot, at) {
  const flags = { dot: defaultDot, caseInsensitive: false };
  for (const kv of s.split(",")) {
    const eq = kv.indexOf("=");
    if (eq < 0) throw new Error(`${at}: bad flag "${kv}"`);
    const k = kv.slice(0, eq).trim();
    const v = kv.slice(eq + 1).trim();
    if (v !== "true" && v !== "false") throw new Error(`${at}: bad flag value "${v}"`);
    if (k === "dot") flags.dot = v === "true";
    else if (k === "case_insensitive") flags.caseInsensitive = v === "true";
    else throw new Error(`${at}: unknown flag "${k}"`);
  }
  return flags;
}

function parseSummaryLines(text) {
  const out = [];
  for (const line of text.split("\n")) {
    const m = line.match(/^corpus=(\S+)\s+engine=(\S+)\s+pass=(\d+)\s+fail=(\d+)/);
    if (m) out.push({ corpus: m[1], engine: m[2], pass: +m[3], fail: +m[4] });
  }
  return out;
}

function step(name, cmd, argv) {
  process.stderr.write(`\n[verify] ${name} → ${cmd} ${argv.join(" ")}\n`);
  const t0 = Date.now();
  const res = spawnSync(cmd, argv, {
    stdio: ["inherit", "pipe", "pipe"],
    encoding: "utf-8",
  });
  const dt = ((Date.now() - t0) / 1000).toFixed(1);
  if (res.status === 0) {
    process.stderr.write(`[verify]   ok in ${dt}s\n`);
  } else {
    process.stderr.write(`[verify]   exit=${res.status} in ${dt}s\n`);
  }
  return { status: res.status, stdout: res.stdout || "", stderr: res.stderr || "" };
}

const makeStats = () => ({ pass: 0, fail: 0, failures: /** @type {string[]} */ ([]) });
// `why` is null when the row passed.
function record(stats, why, describe) {
  if (why === null) stats.pass++;
  else {
    stats.fail++;
    if (stats.failures.length < 10) stats.failures.push(`${describe()}: ${why}`);
  }
}

function rowsOf(file, defaultDot) {
  const rows = [];
  const lines = readFileSync(join(FIXTURES_DIR, file), "utf8").split("\n");
  lines.forEach((raw, i) => {
    const line = raw.replace(/\r$/, "");
    if (!line || line.startsWith("#")) return;
    const at = `${file}:${i + 1}`;
    const cols = line.split("\t");
    if (cols.length < 3) throw new Error(`${at}: a row needs PATTERN, PATH and EXPECTED`);
    const flags =
      cols.length >= 4
        ? parseFlags(cols[3], defaultDot, at)
        : { dot: defaultDot, caseInsensitive: false };
    rows.push({ at, raw: cols[0], path: decode(cols[1]), expected: cols[2], ...flags });
  });
  return rows;
}

// `{ err: kind }` for `err:Kind`, else the answer `value` reads.
function wantOf(row, value) {
  if (row.expected.startsWith("err:")) return { err: row.expected.slice(4) };
  const v = value(row.expected);
  if (v === undefined) throw new Error(`${row.at}: unknown expected "${row.expected}"`);
  return { value: v };
}

function patternsOf(row) {
  let patterns;
  try {
    patterns = JSON.parse(row.raw);
  } catch (e) {
    throw new Error(`${row.at}: bad PATTERNS_JSON ${row.raw} (${e.message})`);
  }
  if (!Array.isArray(patterns) || patterns.length === 0) {
    throw new Error(`${row.at}: PATTERNS_JSON must be a non-empty array`);
  }
  return patterns;
}

const describe = (row, pattern, engine) =>
  `${row.at}: pattern=${JSON.stringify(pattern)} path=${JSON.stringify(row.path)} dot=${row.dot} ci=${row.caseInsensitive}: ${engine}`;

const show = (r) =>
  r.err === undefined ? String(r.value) : `err:${r.err}${r.at === undefined ? "" : `@${r.at}`}`;

async function runJsVerify() {
  const { compileMatcher } = await import("../packages/globstar/src/glob.js");
  const { GlobError } = await import("../packages/globstar/src/error.js");

  // Anything thrown but a GlobError is a bug and stops the run. The corpus
  // counts offsets in UTF-8 bytes, and a JS offset indexes the string.
  function attempt(pattern, f) {
    try {
      return { value: f() };
    } catch (e) {
      if (!(e instanceof GlobError)) throw e;
      const text = Array.isArray(pattern) ? pattern[e.index] : pattern;
      return { err: e.kind, at: e.at && Buffer.byteLength(text.slice(0, e.at)) };
    }
  }
  function judge(got, want) {
    if (got.err === undefined && want.err === undefined && got.value === want.value) return null;
    const tag = want.err?.includes("@") ? `${got.err}@${got.at}` : got.err;
    if (got.err !== undefined && tag === want.err) return null;
    return `got ${show(got)}, expected ${show(want)}`;
  }
  const opts = (row, engine) => ({
    dot: row.dot,
    caseInsensitive: row.caseInsensitive,
    __engine: engine,
  });
  const parseMatch = (s) => (s === "match" ? true : s === "no-match" ? false : undefined);

  const lanes = (rows, patternOf) => {
    const stats = { globstar: makeStats(), nfa: makeStats() };
    for (const row of rows) {
      const pattern = patternOf(row);
      const want = wantOf(row, parseMatch);
      for (const engine of ["globstar", "nfa"]) {
        const got = attempt(pattern, () =>
          compileMatcher(pattern, opts(row, engine === "nfa" ? "nfa" : undefined)).match(row.path),
        );
        record(stats[engine], judge(got, want), () => describe(row, pattern, engine));
      }
    }
    return stats;
  };
  const single = lanes(
    SINGLE_FILES.flatMap((f) => rowsOf(f, true)),
    (row) => decode(row.raw),
  );
  const multi = lanes(rowsOf("corpus/corpus-multi.txt", true), patternsOf);

  // The dir corpora default to `dot=false`, the walker convention; negated
  // rows run too (GLOB_SPEC §15.4). The corpus token of each `DirMatch` kind.
  const DIR_TOKEN = {
    Match: "match",
    Pruned: "pruned",
    Descend: "descend",
    DescendAndMatch: "descend-match",
    DescendAll: "descend-all",
    DescendAllAndMatch: "descend-all-match",
  };
  const parseDir = (s) => (Object.values(DIR_TOKEN).includes(s) ? s : undefined);
  const dirLane = (rows, patternOf) => {
    const stats = makeStats();
    for (const row of rows) {
      const pattern = patternOf(row);
      const got = attempt(
        pattern,
        () => DIR_TOKEN[compileMatcher(pattern, opts(row)).matchDir(row.path).kind],
      );
      record(stats, judge(got, wantOf(row, parseDir)), () => describe(row, pattern, "globstar"));
    }
    return stats;
  };
  const dir = dirLane(rowsOf("corpus/corpus-dir.txt", false), (row) => decode(row.raw));
  const multiDir = dirLane(rowsOf("corpus/corpus-multi-dir.txt", false), patternsOf);

  return [
    { corpus: "single", engine: "globstar", ...single.globstar },
    { corpus: "single", engine: "nfa", ...single.nfa },
    { corpus: "multi", engine: "globstar", ...multi.globstar },
    { corpus: "multi", engine: "nfa", ...multi.nfa },
    { corpus: "dir", engine: "globstar", ...dir },
    { corpus: "mdir", engine: "globstar", ...multiDir },
  ];
}

const sides = [];

if (!SKIP_RUST) {
  const r = step("rust corpus", "cargo", ["test", "--test", "corpus", "--", "--nocapture"]);
  sides.push({
    runtime: "Rust",
    rows: parseSummaryLines(r.stdout + r.stderr),
    spawnStatus: r.status,
    rawStderr: r.stderr,
  });
}

if (!SKIP_JS) {
  process.stderr.write(`\n[verify] js corpus (inline)\n`);
  const t0 = Date.now();
  const rows = await runJsVerify();
  const dt = ((Date.now() - t0) / 1000).toFixed(1);
  process.stderr.write(`[verify]   done in ${dt}s\n`);
  const jsFailures = rows.flatMap((r) => r.failures.map((m) => `[${r.corpus}/${r.engine}] ${m}`));
  sides.push({ runtime: "JS", rows, spawnStatus: 0, rawStderr: jsFailures.join("\n") });
}

const pad = (s, n) => {
  s = String(s);
  return s + " ".repeat(Math.max(0, n - s.length));
};
const rpad = (s, n) => {
  s = String(s);
  return " ".repeat(Math.max(0, n - s.length)) + s;
};

console.log("\n=== verify-corpus summary ===");
console.log(
  `${pad("runtime", 8)} ${pad("corpus", 8)} ${pad("engine", 12)} ${rpad("pass", 6)} ${rpad("fail", 5)}`,
);
console.log("-".repeat(8 + 8 + 12 + 6 + 5 + 4));

// Rust prints in cargo-test name order, JS in author order: sorted so
// both line up.
const CORPUS_ORDER = { single: 0, multi: 1, dir: 2, mdir: 3 };
const ENGINE_ORDER = { globstar: 0, nfa: 1 };
const rowKey = (r) => [CORPUS_ORDER[r.corpus] ?? 99, ENGINE_ORDER[r.engine] ?? 99];
for (const side of sides) {
  side.rows.sort((a, b) => {
    const ka = rowKey(a);
    const kb = rowKey(b);
    return ka[0] - kb[0] || ka[1] - kb[1];
  });
}

let totalFail = 0;
for (const side of sides) {
  for (const r of side.rows) {
    console.log(
      `${pad(side.runtime, 8)} ${pad(r.corpus, 8)} ${pad(r.engine, 12)} ${rpad(r.pass, 6)} ${rpad(r.fail, 5)}`,
    );
    totalFail += r.fail;
  }
  // A side that died, or printed no summary, is a failure however the
  // rows above look.
  if (side.spawnStatus !== 0 || side.rows.length === 0) {
    console.log(
      `${pad(side.runtime, 8)} ${pad("(missing)", 12)} (process exit ${side.spawnStatus})`,
    );
    totalFail += 1;
  }
}

// Both runtimes read the same files, so they must check the same number
// of rows.
if (sides.length === 2) {
  const count = (side) =>
    new Map(side.rows.map((r) => [String(r.corpus) + "/" + String(r.engine), r.pass + r.fail]));
  const [rust, js] = sides.map(count);
  for (const [key, n] of rust) {
    if (js.get(key) !== n) {
      const other = js.has(key) ? String(js.get(key)) : "none";
      console.log(`row count differs for ${String(key)}: Rust ${String(n)}, JS ${other}`);
      totalFail += 1;
    }
  }
}

if (totalFail > 0) {
  console.log("\n--- failure samples (first 10 per engine, per side) ---");
  for (const side of sides) {
    if (side.rawStderr.trim()) {
      console.log(`\n[${side.runtime}]`);
      console.log(side.rawStderr.trimEnd());
    }
  }
  process.exit(1);
}

console.log("\n✓ all engines on all corpora agree with expected truth");
