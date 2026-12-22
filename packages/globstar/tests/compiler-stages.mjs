import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

import {
  N_ANYCHAR,
  N_BRACE,
  N_CLASS,
  N_CONCAT,
  N_GLOBSTAR,
  N_LITERAL,
  N_SEPARATOR,
  N_STAR,
} from "../src/parse/ast.js";
import { escape, parse, splitPrefix } from "../src/parse/parser.js";
import { buildEngine, compileMatcher, parsePatterns } from "../src/glob.js";
import { namedPaths } from "../src/internal.js";
import { utf8Latin1 } from "../src/utf8.js";

const here = dirname(fileURLToPath(import.meta.url));
const engineOf = (patterns, opts) =>
  buildEngine(parsePatterns(patterns, true), { dot: true, caseInsensitive: false, ...opts });
const cases = readFileSync(resolve(here, "../../../fixtures/compiler-stages.tsv"), "utf8");

function bytes(value) {
  let out = "";
  for (let b of value) {
    if (typeof b === "string") b = b.charCodeAt(0);
    if (b === 0x5c) out += "\\\\";
    else if (b === 0x28 || b === 0x29 || b === 0x2c || b === 0x7c || b === 0x5b || b === 0x5d)
      out += `\\x${b.toString(16).padStart(2, "0")}`;
    else if (b >= 0x20 && b <= 0x7e) out += String.fromCharCode(b);
    else out += `\\x${b.toString(16).padStart(2, "0")}`;
  }
  return out;
}

const char = (c) => bytes(utf8Latin1(String.fromCodePoint(c)));

function astDump(node) {
  switch (node.tag) {
    case N_CONCAT:
      return `C(${node.children.map(astDump).join(",")})`;
    case N_LITERAL:
      return `L(${bytes(node.str)})`;
    case N_SEPARATOR:
      return "S";
    case N_ANYCHAR:
      return "Q";
    case N_STAR:
      return "T";
    case N_GLOBSTAR:
      return "G";
    case N_CLASS:
      return `${node.neg ? "N" : "K"}(${node.ranges
        .map(({ lo, hi }) => (lo === hi ? char(lo) : `${char(lo)}-${char(hi)}`))
        .join(",")})`;
    case N_BRACE:
      return `B(${node.branches.map(astDump).join("|")})`;
    default:
      throw new Error(`unknown AST node ${node.tag}`);
  }
}

for (const [index, line] of cases.split("\n").entries()) {
  if (!line || line.startsWith("#")) continue;
  const columns = line.split("\t");
  assert.equal(columns.length, 2, `fixture line ${index + 1}`);
  const [pattern, expectedAst] = columns;
  const parsed = parse(pattern);
  assert.equal(astDump(parsed.body), expectedAst, `AST for ${JSON.stringify(pattern)}`);
}

console.log("✓ shared parser golden cases");

{
  const windows = process.platform === "win32";
  for (const [text, want] of [
    [String.raw`src/a*[b]{c,d}?.ts`, String.raw`src/a\*\[b\]\{c\,d\}\?.ts`],
    [String.raw`!x!`, String.raw`\!x!`],
    [String.raw`a\b`, windows ? "a/b" : String.raw`a\\b`],
    ["file(1).txt", "file(1).txt"],
    ["é/日本", "é/日本"],
    ["", ""],
  ]) {
    assert.equal(escape(text), want, JSON.stringify(text));
  }
  const brace = compileMatcher(`{${escape("a,b")},${escape("}")}}`);
  assert.ok(brace.match("a,b") && brace.match("}") && !brace.match("a"));
  assert.throws(() => escape(new String("a")), {
    name: "TypeError",
    message: "text must be a string, got object",
  });

  const chars = ["a", "/", "*", "?", "\\", "[", "]", "{", "}", ",", "!"];
  const texts = [];
  let last = [""];
  for (let n = 0; n < 3; n++) {
    last = last.flatMap((s) => chars.map((c) => s + c));
    texts.push(...last);
  }
  for (const s of texts) {
    const m = compileMatcher(escape(s));
    for (const t of texts) {
      const same = windows ? t.replaceAll("\\", "/") === s.replaceAll("\\", "/") : t === s;
      assert.equal(m.match(t), same, `escape(${JSON.stringify(s)}) on ${JSON.stringify(t)}`);
    }
  }
}
console.log("✓ an escaped string matches itself alone");

{
  const windows = process.platform === "win32";
  for (const [pattern, negated, prefix, rest] of [
    ["src/**/*.ts", false, "src/", "**/*.ts"],
    ["src/index.ts", false, "src/index.ts", ""],
    ["src/*/", false, "src/", "*/"],
    ["**/*.ts", false, "", "**/*.ts"],
    ["a*/b.ts", false, "", "a*/b.ts"],
    ["../shared/src/*", false, "../shared/src/", "*"],
    ["/*", false, "/", "*"],
    ["{src,lib}/*.ts", false, "", "{src,lib}/*.ts"],
    ["{a}/x/*.ts", false, "{a}/x/", "*.ts"],
    ["{a/*}", false, "{a/", "*}"],
    [String.raw`a\*b/*.ts`, false, "a*b/", "*.ts"],
    ["!src/**/*.test.ts", true, "src/", "**/*.test.ts"],
    ["!!src/*.ts", false, "src/", "*.ts"],
    [String.raw`!\!a/*`, true, "!a/", "*"],
    ["a/!b*", false, "a/", String.raw`\!b*`],
    ["é/日本/*", false, "é/日本/", "*"],
    [
      String.raw`a\\b/*`,
      false,
      windows ? "" : String.raw`a\b/`,
      windows ? String.raw`a\\b/*` : "*",
    ],
  ]) {
    assert.deepEqual(splitPrefix(pattern), { negated, prefix, rest }, JSON.stringify(pattern));
  }
  assert.throws(() => splitPrefix("src/[ab"), { name: "GlobError", kind: "UnterminatedClass" });
  assert.throws(() => splitPrefix(null), {
    name: "TypeError",
    message: "pattern must be a string, got null",
  });

  // Every pattern of one to three of these tokens that compiles, on every
  // path of up to three of these characters: the parts give the pattern
  // back, the body is `prefix` and then what `rest` matches, and `rest` is
  // never negated and has no literal head of its own.
  const every = (items) => {
    const all = [""];
    let last = [""];
    for (let n = 0; n < 3; n++) {
      last = last.flatMap((s) => items.map((c) => s + c));
      all.push(...last);
    }
    return all;
  };
  const paths = every(["a", "b", "/", "*", "!", "{", "}", "\\"]);
  for (const pattern of every(["a", "/", "*", "**", "[a]", "{a,b}", "{a}", "\\*", "!", "\\\\"])) {
    let m;
    try {
      m = compileMatcher(pattern);
    } catch {
      continue;
    }
    const s = splitPrefix(pattern);
    const joined = compileMatcher((s.negated ? "!" : "") + escape(s.prefix) + s.rest);
    assert.ok(!s.rest.startsWith("!"), JSON.stringify(pattern));
    const rest = s.rest === "" ? null : compileMatcher(s.rest);
    if (rest !== null) assert.equal(splitPrefix(s.rest).prefix, "", JSON.stringify(pattern));
    for (const p of paths) {
      const at = `${JSON.stringify(pattern)} on ${JSON.stringify(p)}`;
      const hit = m.match(p);
      assert.equal(joined.match(p), hit, at);
      const q = windows ? p.replaceAll("\\", "/") : p;
      const inBody =
        q.startsWith(s.prefix) &&
        (rest === null ? q === s.prefix : rest.match(q.slice(s.prefix.length)));
      assert.equal(inBody, hit !== s.negated, at);
    }
  }
}
console.log("✓ a split pattern gives itself back");

const namedRows = readFileSync(resolve(here, "../../../fixtures/named-paths.tsv"), "utf8");
for (const line of namedRows.trimEnd().split("\n")) {
  if (line.startsWith("#")) continue;
  const [pattern, , ...want] = line.split("\t");
  assert.deepEqual(namedPaths(pattern), want, pattern);
}
console.log("✓ the named paths match the shared rows");

const prefixesOf = (patterns, options) => compileMatcher(patterns, options).staticPrefixes();
const prefixRows = readFileSync(resolve(here, "../../../fixtures/static-prefixes.tsv"), "utf8");
for (const line of prefixRows.split("\n")) {
  if (!line || line.startsWith("#")) continue;
  const cols = line.split("\t");
  const at = cols.indexOf("=>");
  const patterns = cols.slice(0, at);
  const got = prefixesOf(patterns.length === 1 ? patterns[0] : patterns);
  assert.deepEqual(got, cols.slice(at + 1), JSON.stringify(patterns));
}
assert.deepEqual(prefixesOf("Src/*.ts", { caseInsensitive: true }), ["Src"]);
assert.equal(prefixesOf("{a,b}".repeat(8) + "/x").length, 256);
assert.deepEqual(prefixesOf("{a,b}".repeat(16) + "/x"), [""]);
{
  const branches = Array.from({ length: 1000 }, (_, i) => `b${i}`).join(",");
  const pattern = `{${branches}}/${"z".repeat(20_000)}`;
  const px = prefixesOf(pattern);
  assert.equal(px.length, 1000);
  assert.ok(px.reduce((n, p) => n + p.length, 0) <= 4 * pattern.length, "prefixes stay linear");
}
{
  const pad = (i) => String(i).padStart(4, "0");
  const files = Array.from(
    { length: 4000 },
    (_, i) => `packages/foo/src/components/xyz/Comp${pad(i)}.tsx`,
  );
  assert.equal(prefixesOf(files).length, 4000);
  const names = Array.from({ length: 4096 }, (_, i) => i.toString(16));
  const folder = "x".repeat(16_384);
  assert.deepEqual(prefixesOf(`${folder}/{${names.join(",")}}`), [folder]);
}
console.log("✓ static prefix extraction");

for (const [a, b] of [
  ["**", "**/**"],
  ["a/**", "a/**/**"],
  ["/**", "/**/**"],
  ["\\a", "a"],
]) {
  const union = compileMatcher([a, b]);
  const single = compileMatcher(b);
  for (const path of ["", "a", "a/b", "/a", "/a/b", "x/y"]) {
    assert.equal(union.match(path), single.match(path), `${a} ${b} ${path}`);
    assert.equal(union.matchDir(path), single.matchDir(path), `${a} ${b} ${path}`);
  }
}
const ciSet = engineOf(["Src/A.ts", "src/a.ts", "LIB/b.ts", "x/*.md"], { caseInsensitive: true });
assert.ok(ciSet.shape().includes("literals 2"), ciSet.shape());
console.log("✓ a member spelled two ways matches as that member");

{
  const prefix = Array.from({ length: 17 }, (_, i) => `p${i}/`).join("");
  const members = Array.from({ length: 200 }, (_, i) => `${prefix}n${i}/*.log`);
  const union = engineOf(members);
  assert.ok(union.shape().includes("| chains 1 |"), union.shape());
  assert.ok(union.isMatch(`${prefix}n7/x.log`) && !union.isMatch(`${prefix}n200/x.log`));
}
console.log("✓ members apart in one literal merge however deep they lie");

{
  const files = Array.from({ length: 10_000 }, (_, i) => `src/m${i % 100}/f${i}.ts`);
  const union = engineOf(files);
  assert.ok(union.shape().includes("| literals 10000 |"), union.shape());
  assert.ok(union.isMatch("src/m7/f9907.ts") && !union.isMatch("src/m7/f9908.ts"));
}
console.log("✓ a union of many file names keeps its literal set");

// One id more than a word has bits (64 chains and the literal set): the
// index picks by id, not by bit.
{
  const members = Array.from({ length: 64 }, (_, i) => `d${i}/**/*.x${i}`);
  const union = engineOf([...members, "a/b.txt", "c.txt"]);
  assert.ok(union.shape().includes("| chains 64 | literals 2 |"), union.shape());
  for (let i = 0; i < 64; i++) assert.ok(union.isMatch(`d${i}/q/f.x${i}`), `d${i}`);
  assert.ok(union.isMatch("a/b.txt") && union.isMatch("c.txt"));
  assert.ok(!union.isMatch("d1/q/f.x2"));
}
console.log("✓ a union past a word's chains names each by id");

{
  const keyed = Array.from({ length: 5000 }, (_, i) => `d${i}/*/n${i}.js`);
  const stems = Array.from({ length: 100 }, (_, i) => `**/abcd${i}*.js`);
  const infixes = Array.from({ length: 100 }, (_, i) => `*${i}*/**`);
  const keyless = Array.from({ length: 100 }, (_, i) => "?".repeat(i + 1) + "/**");
  const crowded = Array.from({ length: 100 }, (_, i) => `d${i}/q${i}*/n.js`);
  const product = ["{a/x,b/y}/".repeat(30) + "*.x"];
  const roomy = Array.from({ length: 1100 }, (_, i) => `d${i}/[a-h][a-h]x${i}`);
  const paths = [
    "d7/x/n7.js",
    "d4999/q/n4999.js",
    "d7/x/n8.js",
    "d7/n7.js",
    "src/abcd17x.js",
    "src/abcdef.js",
    "a17b/c",
    "x17/",
    "d7/q7/n.js",
    "d7/q8/n.js",
    "d7/abx7",
    "d7/aix7",
    "a/x/".repeat(30) + "f.x",
    "b/y/".repeat(29) + "f.x",
  ];
  for (const [members, chains] of [
    [keyed, "| chains 5000 |"],
    [stems, "| chains 100 |"],
    [infixes, "| chains 100 |"],
    [keyless, "| chains 0 |"],
    [crowded, "| chains 100 |"],
    [product, "| chains 0 |"],
    [roomy, "| chains 0 |"],
  ]) {
    const union = engineOf(members);
    assert.ok(union.shape().includes(chains), union.shape());
    const nfa = compileMatcher(members, { __engine: "nfa" });
    for (const path of paths) assert.equal(union.isMatch(path), nfa.match(path), path);
    if (members === keyed) {
      assert.ok(union.isMatch("d4999/q/n4999.js") && !union.isMatch("d7/x/n8.js"));
    }
  }
}
console.log("✓ a union of many wildcard members keeps its chains while indexed");

{
  const small = ["**/*foo*/**", "*bar*/**", "**/*baz*", "**/*Q?x*"];
  const shared = Array.from({ length: 100 }, (_, i) => `**/s*${i}x*`);
  const mixed = Array.from({ length: 12 }, (_, i) => `**/*w${i}q*`);
  const deep = Array.from({ length: 12 }, (_, i) => [`**/s*${i}y*/**`, `t*${i}y*/**`]);
  const ends = Array.from({ length: 12 }, (_, i) => [
    `**/src*${i}`,
    `**/Q${i}*.ts`,
    `**/src*${i}*`,
  ]);
  const paths = [
    "a/foo/b",
    "a/xFOOy/b",
    "bar/c",
    "xbarx/c",
    "c/bar",
    "a/baz",
    "a/Qzx",
    "a/qzx",
    "d7/s17x",
    "d7/sa17xb",
    "D7/S17X",
    "d7/t17x",
    "a/w3q",
    "A/W3Q",
    "w3q/a",
    "xbarx",
    "a/src7",
    "a/srcq7",
    "a/SRC7",
    "a/7q.ts",
    "a/q7.ts",
    "a/src7q",
    "a/sr7",
    "a/q7z.ts",
    "a/Q7z.TS",
    "a/s7y/b",
    "a/sa7yb/b",
    "A/S7Y/b",
    "a/s7z/b",
    "a/s7y",
    "t7y/b",
    "T7Y/b",
    "a/t7y/b",
    "t7/y",
  ];
  for (const caseInsensitive of [false, true]) {
    for (const members of [small, shared, mixed, deep.flat(), ends.flat()]) {
      const union = compileMatcher(members, { caseInsensitive });
      const nfa = compileMatcher(members, { caseInsensitive, __engine: "nfa" });
      for (const path of paths) assert.equal(union.match(path), nfa.match(path), path);
    }
  }
  const union = compileMatcher(shared, { caseInsensitive: true });
  assert.ok(union.match("D7/S17X") && !union.match("d7/t17x"));
}
console.log("✓ a union finds a member by a literal inside a segment");

// Ten members are 31 states and the accept state, the last bit of a small
// NFA's int32; eleven are stepped sparsely.
{
  const members = (n) => Array.from({ length: n }, (_, i) => `**/a${i}*/**/b${i}?`);
  const paths = ["", "x", "a9", "a9/b9", "a9/b9x", "q/a9z/r/b9x", "a9/b8x", "a0/b0x", "a10/b10x"];
  for (const [n, nfa] of [
    [10, "nfa small"],
    [11, "nfa sparse"],
  ]) {
    const union = engineOf(members(n), { __engine: "nfa" });
    assert.ok(union.shape().endsWith(nfa), union.shape());
    const each = members(n).map((p) => engineOf([p]));
    for (const path of paths) {
      const answers = (m) => {
        const dir = m.matchDir(path);
        return [m.isMatch(path), dir.matches(), dir.mayMatchBelow()];
      };
      const any = each.map(answers).reduce((a, b) => a.map((x, i) => x || b[i]));
      assert.deepEqual(answers(union), any, `${n} ${path}`);
    }
  }
}
console.log("✓ a union of 32 states keeps its accept state in the sign bit");

// `k5/` names `k5` itself; in the sparse NFA a join stands between `k5` and
// that empty segment.
{
  const union = engineOf(Array.from({ length: 60 }, (_, i) => `k${i}{/,*x/y}`));
  assert.ok(union.shape().endsWith("nfa sparse"), union.shape());
  assert.equal(union.matchDir("k5").kind, "Match");
  assert.equal(union.matchDir("k5ax").kind, "Descend");
  const cut = engineOf([`k/${"{/,a,}".repeat(40)}{,/}`]);
  assert.ok(cut.shape().endsWith("nfa sparse"), cut.shape());
  assert.equal(cut.matchDir("k").kind, "DescendAndMatch");
}
console.log("✓ the sparse NFA matches a folder named through a join");

for (const bad of [
  { caseInsensitive: "false" },
  { dot: 0 },
  { nocase: true },
  { __engine: 42 },
  { __engine: "NFA" },
  "x",
  7,
  [],
  [true],
]) {
  assert.throws(() => compileMatcher("*.txt", bad), TypeError, JSON.stringify(bad));
}
assert.equal(compileMatcher("*.TXT", { caseInsensitive: undefined }).match("a.txt"), false);
Object.prototype.dot = false;
try {
  assert.equal(compileMatcher("**").match("a/.env"), true, "an inherited key changes nothing");
} finally {
  delete Object.prototype.dot;
}
console.log("✓ matcher options are checked");

{
  const { GlobError, MAX_PATTERN_LEN, MAX_BRACE_NESTING, globstar } =
    await import("../src/index.js");
  const thrown = (f) => {
    try {
      f();
    } catch (e) {
      return e;
    }
    throw new Error("no error");
  };
  const member = thrown(() => compileMatcher(["src/**", "src/**", "lib/[a"]));
  assert.ok(member instanceof GlobError);
  assert.equal(member.kind, "UnterminatedClass");
  assert.equal(member.index, 2);
  assert.equal(member.at, 4);
  assert.ok(member.message.startsWith("pattern 2: "), member.message);
  assert.equal(thrown(() => compileMatcher("lib/[a")).index, undefined);
  const range = thrown(() => compileMatcher("src/[abcz-a].ts"));
  assert.equal(range.at, 8);
  const json = JSON.parse(JSON.stringify(range));
  assert.equal(json.message, range.message);
  assert.deepEqual([json.kind, json.at, json.low, json.high], ["InvalidRange", 8, 0x7a, 0x61]);
  // An offset indexes the string, whatever the UTF-8 length before it.
  for (const [pattern, at] of [
    ["é/[a", 2],
    ["😀/{a", 3],
    ["中文/a\\/b", 4],
    ["é[z-a]", 2],
  ]) {
    assert.equal(thrown(() => compileMatcher(pattern)).at, at, pattern);
  }
  assert.equal(compileMatcher(new Set(["*.ts", "*.js"])).match("a.js"), true);
  assert.throws(() => compileMatcher(new String("src/**")), {
    name: "TypeError",
    message: "pattern must be a string, got object",
  });
  assert.deepEqual([MAX_PATTERN_LEN, MAX_BRACE_NESTING], [65536, 32]);
  assert.deepEqual([globstar("*.js")("a.js"), globstar(["*.js"])("a.ts")], [true, false]);
  assert.equal(thrown(() => compileMatcher([])).kind, "EmptyPatternSet");
  assert.ok(thrown(() => compileMatcher("[~- ]")).message.includes("`~-\\x20`"));
  assert.throws(() => compileMatcher("*").match(1), {
    name: "TypeError",
    message: "path must be a string, got number",
  });
}
console.log("✓ errors and API surface");

{
  const heavy = "{a,b,/}".repeat(100);
  const each = "{a,b,/}".repeat(28);
  for (const members of [
    ["a", heavy],
    [each, `x/${each}`],
  ]) {
    const union = compileMatcher(members);
    const alone = members.map((p) => compileMatcher(p));
    for (const path of ["a", "ab/ba", "x/a/b", "x//", "/a/b/", "abc", "x/ab"]) {
      assert.equal(
        union.match(path),
        alone.some((m) => m.match(path)),
        path,
      );
    }
  }
  const each10 = "{,/}".repeat(10) + "**/f";
  const members = Array.from({ length: 10 }, (_, i) => `${each10}${i}`);
  const union = compileMatcher(members);
  const alone = members.map((p) => compileMatcher(p));
  for (const path of ["f0", "a/f3", "/f9", "a//b/f1", "///f2", "f", "a/f10"]) {
    assert.equal(
      union.match(path),
      alone.some((m) => m.match(path)),
      path,
    );
  }
  assert.ok(union.match("a/f3") && !union.match("f"));
}
console.log("✓ members that compile alone compile together");

{
  const { MAX_PATTERN_LEN } = await import("../src/index.js");
  compileMatcher("a".repeat(MAX_PATTERN_LEN));
  assert.throws(() => compileMatcher("a".repeat(MAX_PATTERN_LEN + 1)), {
    kind: "TooLong",
    len: MAX_PATTERN_LEN + 1,
    max: MAX_PATTERN_LEN,
  });
  compileMatcher("é".repeat(MAX_PATTERN_LEN / 2));
  assert.throws(() => compileMatcher("é".repeat(MAX_PATTERN_LEN / 2) + "a"), { kind: "TooLong" });
  for (const [unit, bytes] of [
    ["é", 2],
    ["中", 3],
    ["😀", 4],
  ]) {
    const pattern = unit.repeat(MAX_PATTERN_LEN + 1);
    const len = (pattern.length / unit.length) * bytes;
    assert.throws(() => compileMatcher(pattern), { kind: "TooLong", len });
  }
  const big = "é".repeat(8 << 20);
  big.charCodeAt(0);
  const before = process.memoryUsage().arrayBuffers;
  assert.throws(() => compileMatcher(big), { kind: "TooLong", len: 16 << 20 });
  const grew = process.memoryUsage().arrayBuffers - before;
  assert.ok(grew < 1 << 20, `refusing a 16 MB pattern allocated ${grew} bytes`);
}
for (const [pattern, at] of [
  ["\ud800", 0],
  ["a\udc00", 1],
  ["😀\ud83d", 2],
]) {
  assert.throws(() => compileMatcher(pattern), {
    name: "TypeError",
    message: `pattern must be well-formed UTF-16, got a lone surrogate at index ${at}`,
  });
  assert.throws(() => compileMatcher(["a", pattern]), TypeError);
}
assert.equal(compileMatcher("😀*").match("😀x"), true);
assert.deepEqual(
  [compileMatcher("a?").match("a\ud800"), compileMatcher("a??").match("a\ud800")],
  [true, false],
);
console.log("✓ limits");

{
  const shapes = readFileSync(resolve(here, "../../../fixtures/engine-shapes.tsv"), "utf8");
  let rows = 0;
  for (const line of shapes.split("\n")) {
    if (line === "" || line.startsWith("#")) continue;
    const [want, ...patterns] = line.split("\t");
    assert.equal(engineOf(patterns).shape(), want, patterns.join(" + ").slice(0, 60));
    rows++;
  }
  assert.ok(rows >= 20, `only ${rows} rows`);
}
console.log("✓ engine shapes");

{
  const { isPathSep } = await import("../src/engine/bytes.js");
  const inClass = (ranges, b) => !isPathSep(b) && ranges.some(({ lo, hi }) => b >= lo && b <= hi);
  for (const pattern of [
    "[a]",
    "[!a]",
    "[a-c]",
    "[!a-c]",
    "[]a]",
    "[]-]",
    "[a-]",
    "[\\]]",
    "[\\\\]",
    "[\x01-\x7f]",
    "[!\x01-\x7f]",
    "[\x1f-\x21]",
    "[?-A]",
    "[bbbbbb]",
    "[a-cb-dz]",
    "[!\u{e9}]",
    "[\u{e9}-\u{ff}]",
    "[a-\u{e9}]",
    "[\u{4e00}-\u{9fa5}\u{e9}]",
    "[!\u{6c49}\u{1f600}x]",
    "[\u{ff}\u{e9}-\u{100}]",
  ]) {
    const cls = parse(pattern).body;
    assert.equal(cls.tag, N_CLASS, pattern);
    const wide = [0x80, 0xe8, 0xe9, 0xea, 0xff, 0x100, 0x4e00, 0x6c49, 0x9fa5, 0x1f600];
    for (const ci of [false, true]) {
      const m = compileMatcher("x" + pattern, { caseInsensitive: ci });
      for (let b = 1; b < 0x80; b++) {
        if (b === 0x2f || (process.platform === "win32" && b === 0x5c)) continue;
        const listed = (c) => inClass(cls.ranges, c);
        const letter = /[a-z]/i.test(String.fromCharCode(b));
        const want = (listed(b) || (ci && letter && listed(b ^ 0x20))) !== cls.neg;
        assert.equal(m.match("x" + String.fromCharCode(b)), want, `${pattern} (ci ${ci}) at ${b}`);
      }
      // The members past ASCII as a JS class: `iu` is simple case folding,
      // and leaving ASCII out keeps it apart from the characters past it.
      const members = cls.ranges
        .filter(({ hi }) => hi >= 0x80)
        .map(({ lo, hi }) => `\\u{${Math.max(lo, 0x80).toString(16)}}-\\u{${hi.toString(16)}}`)
        .join("");
      const past = new RegExp(`^[${members}]$`, ci ? "iu" : "u");
      for (const c of wide) {
        const want = past.test(String.fromCodePoint(c)) !== cls.neg;
        const at = `${pattern} (ci ${ci}) at ${c.toString(16)}`;
        assert.equal(m.match("x" + String.fromCodePoint(c)), want, at);
      }
    }
  }
}
console.log("✓ class tables");
