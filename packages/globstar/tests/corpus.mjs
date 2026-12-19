// The golden corpus, twin of crates/globstar/tests/corpus.rs: the
// single-pattern and multi-pattern rows through the public API and through
// the segment engine's NFA alone (`__engine: "nfa"`), the `matchDir` rows
// through the public API. Single-pattern rows are every `fixtures/corpus`
// file but the dir and multi ones and the other platform's, and
// `fixtures/ecosystem/{js,rust}/*.txt` (a row may expect `err:Kind`).
// No row is skipped, except the ecosystem files on Windows.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { compileMatcher, GlobError } from "../src/index.js";

const FIXTURES = resolve(dirname(fileURLToPath(import.meta.url)), "../../../fixtures");
const WINDOWS = process.platform === "win32";

const txtFiles = (dir) =>
  readdirSync(resolve(FIXTURES, dir))
    .filter((name) => name.endsWith(".txt"))
    .sort()
    .map((name) => `${dir}/${name}`);

const NOT_SINGLE = [
  "corpus/corpus-dir.txt",
  "corpus/corpus-multi.txt",
  "corpus/corpus-multi-dir.txt",
  WINDOWS ? "corpus/corpus-unix.txt" : "corpus/corpus-windows.txt",
];

// The ecosystem corpus was recorded on POSIX, so Windows skips it.
const SINGLE_FILES = [
  ...txtFiles("corpus").filter((file) => !NOT_SINGLE.includes(file)),
  ...(WINDOWS ? [] : ["js", "rust"].flatMap((side) => txtFiles(`ecosystem/${side}`))),
];

// A field as it is, except that a tab is `⇥` and a newline `⏎`.
const decode = (s) => s.replaceAll("⇥", "\t").replaceAll("⏎", "\n");

// `dot=` and `case_insensitive=`, each `true` or `false`; anything else
// stops the run.
function parseFlags(s, flags, at) {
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

function patternsOf(raw, at) {
  let patterns;
  try {
    patterns = JSON.parse(raw);
  } catch (e) {
    throw new Error(`${at}: bad PATTERNS_JSON ${raw} (${e.message})`);
  }
  if (!Array.isArray(patterns) || patterns.length === 0) {
    throw new Error(`${at}: PATTERNS_JSON must be a non-empty array`);
  }
  return patterns;
}

// `answer` reads EXPECTED, `undefined` for a word it does not know; a
// row's `want` is `{ err }` for `err:Kind`, else `{ value }`.
function rowsOf(files, defaultDot, answer, multi = false) {
  return files.flatMap((file) =>
    readFileSync(resolve(FIXTURES, file), "utf8")
      .split("\n")
      .flatMap((raw, i) => {
        const line = raw.replace(/\r$/, "");
        const at = `${file}:${i + 1}`;
        if (line.startsWith("#") && line.includes("\t"))
          throw new Error(`${at}: a comment holds no tab`);
        if (!line || line.startsWith("#")) return [];
        const cols = line.split("\t");
        if (cols.length < 3) throw new Error(`${at}: a row needs PATTERN, PATH and EXPECTED`);
        const flags = { dot: defaultDot, caseInsensitive: false };
        if (cols.length >= 4) parseFlags(cols[3], flags, at);
        let want;
        if (cols[2].startsWith("err:")) want = { err: cols[2].slice(4) };
        else {
          want = { value: answer(cols[2]) };
          if (want.value === undefined) throw new Error(`${at}: unknown expected "${cols[2]}"`);
        }
        const pattern = multi ? patternsOf(cols[0], at) : decode(cols[0]);
        return [{ at, pattern, path: decode(cols[1]), want, ...flags }];
      }),
  );
}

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

const show = (r) =>
  r.err === undefined ? String(r.value) : `err:${r.err}${r.at === undefined ? "" : `@${r.at}`}`;

function judge(got, want) {
  if (got.err === undefined && want.err === undefined && got.value === want.value) return null;
  const tag = want.err?.includes("@") ? `${got.err}@${got.at}` : got.err;
  if (got.err !== undefined && tag === want.err) return null;
  return `got ${show(got)}, expected ${show(want)}`;
}

// Every row on every engine named; the first ten failures are printed.
function run(corpus, rows, engines, ask) {
  assert.ok(rows.length > 0, `no ${corpus} corpus rows loaded`);
  const failures = [];
  for (const row of rows) {
    for (const engine of engines) {
      const opts = { dot: row.dot, caseInsensitive: row.caseInsensitive, __engine: engine };
      const got = attempt(row.pattern, () => ask(compileMatcher(row.pattern, opts), row.path));
      const why = judge(got, row.want);
      if (why !== null) {
        failures.push(
          `${row.at}: pattern=${JSON.stringify(row.pattern)} path=${JSON.stringify(row.path)} dot=${row.dot} ci=${row.caseInsensitive}: ${engine ?? "globstar"}: ${why}`,
        );
      }
    }
  }
  for (const f of failures.slice(0, 10)) console.error(`  FAIL: ${f}`);
  assert.equal(failures.length, 0, `${failures.length} ${corpus} corpus assertion(s) failed`);
  console.log(`✓ ${corpus}: ${rows.length} rows${engines.length > 1 ? ", on both engines" : ""}`);
}

const parseMatch = (s) => (s === "match" ? true : s === "no-match" ? false : undefined);
const isMatch = (m, path) => m.match(path);
run("single", rowsOf(SINGLE_FILES, true, parseMatch), [undefined, "nfa"], isMatch);
run(
  "multi",
  rowsOf(["corpus/corpus-multi.txt"], true, parseMatch, true),
  [undefined, "nfa"],
  isMatch,
);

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
const dirKind = (m, path) => DIR_TOKEN[m.matchDir(path).kind];
run("dir", rowsOf(["corpus/corpus-dir.txt"], false, parseDir), [undefined], dirKind);
run("mdir", rowsOf(["corpus/corpus-multi-dir.txt"], false, parseDir, true), [undefined], dirKind);
