#!/usr/bin/env node
// JS↔Rust differential fuzzer: random (pattern, path, flags) cases run
// through the JS matcher and, over one stdin stream, through the Rust
// `difftest` harness (the `fuzz` profile: release speed with
// `debug_assert!` and overflow checks on); every token must agree. A
// divergence reproduces from its seed. About 5% of the cases are long.
// Half the single-pattern paths are an instance of the pattern, each `?`
// filled with one character, at times with one character added or dropped.
// One single pattern in five is a line of segments, `**` often among names
// that repeat, which is where a chain runs between two `**` and where a
// `**` beside a brace may take no segment.
// Three properties hold besides, checked on the JS side (Rust agrees with
// it token for token): a union answers what its members do together,
// every path a pattern matches lies under one of its static prefixes,
// which come in byte order and none under another, and a directory's
// verdict holds for the directory and the paths below it. So do the
// spec's cheaper rules, on every case but a prefix one (`ruleFailure`),
// among them that `escape` turns each path into a pattern matching that
// path alone, and that a pattern's `splitPrefix` parts give it back.
// A single pattern answers as `reference.mjs`, a matcher written from the
// spec alone, off Windows, on a path and on whether a directory matches: a
// bug in both twins passes every check but this.
// Half the union and prefix cases are variants of one member, and their
// paths instances of a member with one segment swapped, which is where
// factoring merges. One union case in ten is an ignore list of 20 to 400
// members, which is where the chain index picks. One case in fifty is from
// the stress lane, past the caps and budgets: a brace that crosses `/`
// repeated until the pieces glue, a tail behind `**/` too long to check
// below a directory or to fit one NFA word, and lists where one key holds
// more than 64 members.
//
//   node scripts/fuzz.mjs                         # 50k mixed cases, seed 1
//   node scripts/fuzz.mjs --seed 99 --count 200000
//   node scripts/fuzz.mjs --mode m                # is_match (negation included)
//   node scripts/fuzz.mjs --mode n                # is_match on the NFA (no chains)
//   node scripts/fuzz.mjs --mode d                # match_dir (negation included)
//   node scripts/fuzz.mjs --mode u                # union is_match
//   node scripts/fuzz.mjs --mode un               # union is_match on the NFA
//   node scripts/fuzz.mjs --mode ud               # union match_dir
//   node scripts/fuzz.mjs --mode s                # static_prefixes
//   node scripts/fuzz.mjs --mode big              # ignore lists only (u, un, ud)
//   node scripts/fuzz.mjs --mode x                # the stress lane alone
//   node scripts/fuzz.mjs --seeds 1-20 --count 100000  # a seed sweep, as each night runs
//   node scripts/fuzz.mjs --mode m --seed 7 --case 42   # one case again, as a failure names it
//
// A failure names its seed and case; the first one is also shrunk.

import { spawnSync } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { compileMatcher } from "../packages/globstar/src/glob.js";
import { GlobError } from "../packages/globstar/src/error.js";
import { escape, splitPrefix } from "../packages/globstar/src/parse/parser.js";
import { compileRef, compileRefDir } from "./reference.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
process.chdir(ROOT);

function argVal(name, def) {
  const i = process.argv.indexOf(name);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
}
function usage(message) {
  console.error(`[fuzz] ${message}`);
  process.exit(2);
}
const int = (name, value) => {
  if (!/^\d+$/.test(value)) usage(`${name} needs a whole number, got ${JSON.stringify(value)}`);
  return Number(value);
};
const COUNT = int("--count", argVal("--count", "50000"));
if (COUNT === 0) usage("--count 0 tests nothing");
const MODE = argVal("--mode", "all");
if (!["all", "m", "n", "d", "u", "un", "ud", "s", "big", "x"].includes(MODE))
  usage(`unknown --mode ${MODE}`);
const MAX_SAMPLES = int("--max-samples", argVal("--max-samples", "30"));
const CASE = argVal("--case", null) === null ? null : int("--case", argVal("--case"));
const SEEDS = (() => {
  const range = argVal("--seeds", null);
  if (range) {
    const m = /^(\d+)-(\d+)$/.exec(range);
    if (!m || Number(m[1]) > Number(m[2]))
      usage(`--seeds needs A-B with A <= B, got ${JSON.stringify(range)}`);
    const out = [];
    for (let s = Number(m[1]); s <= Number(m[2]); s++) out.push(s);
    return out;
  }
  return [int("--seed", argVal("--seed", "1"))];
})();

// mulberry32
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Valid UTF-8 (patterns cross Rust's `&str` API), biased toward what
// drifts: classes, braces, every `**` position, escapes, stray closers,
// non-ASCII.
const PAT_TOKENS = [
  "a",
  "b",
  "c",
  "z",
  "A",
  "Z",
  ".",
  "-",
  "_",
  "0",
  "9",
  "/",
  "*",
  "?",
  "??",
  "???",
  "**",
  "**/",
  "/**",
  "/**/",
  "//",
  "[abc]",
  "[!abc]",
  "[^abc]",
  "[a-z]",
  "[A-Z]",
  "[0-9]",
  "[]a]",
  "[!]a]",
  "[/]",
  "[\\]]",
  "[\\\\]",
  "[a-]",
  "[-a]",
  "[z-a]",
  "[.]",
  "[!.]",
  "[é-中]",
  "[!é]",
  "[À-ÿ]",
  "É",
  "Σ",
  "\u212A",
  "[🎉a]",
  "[!中🎉]",
  "{a,b}",
  "{a,bc,def}",
  "{a}",
  "{,a}",
  "{a,}",
  "{ab,{c,d}}",
  "{a,b}{c,d}",
  "{**,a}/",
  "{/,a,}",
  "{a/,a//}",
  "{,/}",
  "{a,/}",
  "{a/,}",
  "\\*",
  "\\?",
  "\\[",
  "\\]",
  "\\{",
  "\\}",
  "\\a",
  "\\.",
  "\\\\",
  "\\!",
  "\\/",
  "@(a)",
  "!(a)",
  "+(a)",
  "?(a)",
  "(",
  ")",
  "()",
  "|",
  "@",
  "+",
  "é",
  "ü",
  "中",
  "🎉",
  "!",
  "src/",
  ".txt",
  "foo",
  "node_modules",
];
// JS strings: the `\xHH` tokens are Latin-1 characters, and a lone
// surrogate goes to Rust as U+FFFD, which is how the JS package reads it
// (GLOB_SPEC §2.1), so a divergence finds a JS that reads it otherwise.
const PATH_TOKENS = [
  "a",
  "b",
  "c",
  "z",
  "A",
  "Z",
  ".",
  "..",
  "-",
  "_",
  "0",
  "9",
  "/",
  "//",
  "foo",
  "bar",
  ".hidden",
  "x.txt",
  "src",
  "a/b",
  "a/b/c",
  "",
  "é",
  "ü",
  "É",
  "ς",
  "\u017F",
  "ẞ",
  "中",
  "🎉",
  "\uD800",
  "\uDC00",
  "\xc3\xa9",
  "\xe4\xb8\xad",
  "\xff",
  "\x00",
  "\x80",
  "[abc]",
  "{a}",
  "a/",
  "/a",
  "\\",
  "a\\b",
  "ABC",
  "Abc",
  "node_modules",
  ".txt",
];

// The wire codec of tools/difftest/src/main.rs.
const ENC = new TextEncoder();
function escapeBytes(bytes) {
  let out = "";
  for (const b of bytes) {
    if (b === 0x5c) out += "\\\\";
    else if (b >= 0x20 && b <= 0x7e) out += String.fromCharCode(b);
    else out += "\\x" + b.toString(16).padStart(2, "0");
  }
  return out;
}
const patternWire = (s) => escapeBytes(ENC.encode(s));
const pathWire = patternWire;

// The corpus token of each `DirMatch` kind.
const DIR_TOKEN = {
  Match: "match",
  Pruned: "pruned",
  Descend: "descend",
  DescendAndMatch: "descend-match",
  DescendAll: "descend-all",
  DescendAllAndMatch: "descend-all-match",
};

// Paths of one or more non-empty segments (GLOB_SPEC §15.2): a covered
// directory matches each of them below it.
const TAILS = ["q", "Q", ".h", ".", "..", "x.ts", "é", "É", "a/b", ".git/x/y", "a/../b"];

// On Windows `\` is a separator in a path too (GLOB_SPEC §2.2), and CI
// fuzzes there as well.
const WINDOWS = process.platform === "win32";
const isSep = (b) => b === 0x2f || (WINDOWS && b === 0x5c);
const DOT_LED = WINDOWS ? /(^|[/\\])\./ : /(^|\/)\./;
// A path below a directory continues it with non-empty segments, so a tail
// with an empty one, as in `src//x`, names no entry (GLOB_SPEC §15.2).
const EMPTY_SEG = WINDOWS ? /(^|[/\\])([/\\]|$)/ : /(^|\/)(\/|$)/;
// A directory's path without its trailing separators (GLOB_SPEC §15.3).
const trimDir = (p) => p.replace(WINDOWS ? /(?<=[^])[/\\]+$/ : /(?<=[^])\/+$/, "");

const UNION = new Set(["u", "un", "ud"]);
const NFA = new Set(["n", "un"]);
const DIR = new Set(["d", "ud"]);

function jsResult(c) {
  const opts = { dot: c.dot, caseInsensitive: c.ci, __engine: NFA.has(c.cmd) ? "nfa" : undefined };
  try {
    if (c.cmd === "s") {
      const one = c.patterns.length === 1 ? c.patterns[0] : c.patterns;
      const px = compileMatcher(one, opts).staticPrefixes().map(patternWire);
      return "px:" + px.join(",");
    }
    const m = compileMatcher(UNION.has(c.cmd) ? c.patterns : c.pat, opts);
    if (DIR.has(c.cmd)) return DIR_TOKEN[m.matchDir(c.input).kind];
    return m.match(c.input) ? "match" : "no-match";
  } catch (e) {
    if (!(e instanceof GlobError)) return "err:UNKNOWN(" + (e && e.message) + ")";
    // A JS offset indexes the string, and the Rust one counts UTF-8 bytes.
    const text = c.patterns ? c.patterns[e.index ?? 0] : c.pat;
    const at = e.at === undefined ? "" : `@${Buffer.byteLength(text.slice(0, e.at))}`;
    return `err:${e.kind}${at}${e.index === undefined ? "" : `#${e.index}`}`;
  }
}

// A matched path lies under a static prefix (theory 03, Proposition 2);
// a union's answer is its members' together; a directory matches as its
// members say and whenever its path does, is pruned only above no match
// and covered only above matches (GLOB_SPEC §15.2, §15.5, §16.2).
function propertyFailure(c) {
  if (c.sample === undefined && !UNION.has(c.cmd)) return null;
  const opts = { dot: c.dot, caseInsensitive: c.ci };
  let union;
  let members;
  try {
    union = compileMatcher(c.patterns ?? c.pat, {
      ...opts,
      __engine: NFA.has(c.cmd) ? "nfa" : undefined,
    });
    members = (c.patterns ?? [c.pat]).map((p) => compileMatcher(p, opts));
  } catch {
    return null;
  }
  const hit = (path) => members.some((m) => m.match(path));
  if ((c.cmd === "u" || c.cmd === "un") && union.match(c.input) !== hit(c.input)) {
    return `union ${!hit(c.input)} on ${JSON.stringify(c.input)}`;
  }
  if (c.cmd === "s") {
    const px = union.staticPrefixes().map((p) => Buffer.from(p).toString("latin1"));
    if (px.some((p, k) => k > 0 && !(px[k - 1] < p))) {
      return `static prefixes ${JSON.stringify(px)} out of order`;
    }
    const covers = (a, b) => a !== b && b.startsWith(a) && (a === "" || b[a.length] === "/");
    if (px.some((a) => px.some((b) => covers(a, b)))) {
      return `static prefixes ${JSON.stringify(px)}: one lies under another`;
    }
    const path = c.sample.find((p) => hit(p) && !underPrefix(union.staticPrefixes(), p, c.ci));
    if (path !== undefined) return `${JSON.stringify(path)} under no static prefix`;
  }
  if (DIR.has(c.cmd)) {
    const dir = trimDir(c.input);
    const v = union.matchDir(c.input);
    const said = `matchDir ${DIR_TOKEN[v.kind]} on ${JSON.stringify(c.input)}`;
    // A directory matches `P` when its path does, and `!P` only then.
    const negated = c.patterns === undefined && /^(!!)*!(?!!)/.test(c.pat);
    if (hit(dir) !== negated && v.matches() === negated) {
      return `${said}, whose path ${negated ? "does not match" : "matches"}`;
    }
    const named = members.some((m) => m.matchDir(c.input).matches());
    if (v.matches() !== named) return `${said}, its members say ${named}`;
    const under = dir === "" ? "" : dir + "/";
    if (!v.mayMatchBelow()) {
      const below = (p) => p.startsWith(under) && !EMPTY_SEG.test(p.slice(under.length));
      const path = c.sample.find((p) => below(p) && hit(p));
      if (path !== undefined) return `${said}, yet ${JSON.stringify(path)} matches`;
    }
    if (v.matchesAllBelow()) {
      const tail = TAILS.find((t) => !hit(under + t));
      if (tail !== undefined) return `${said}, yet ${JSON.stringify(under + tail)} does not match`;
    }
  }
  return null;
}

// Each letter to its other case when that is one character on the same
// side of ASCII (GLOB_SPEC §13): `ß` does not become `SS`, nor `K` `k`.
const flip = (p) =>
  p.replace(/\p{L}/gu, (ch) => {
    const to = ch === ch.toLowerCase() ? ch.toUpperCase() : ch.toLowerCase();
    const same = [...to].length === 1 && to < "\x80" === ch < "\x80";
    return same && new RegExp(`^${to}$`, "iu").test(ch) ? to : ch;
  });

// On the engine the case names: `escape(p)` matches `p` alone (GLOB_SPEC
// §18); `!P` answers the opposite of `P` (§11.1); `dot` changes nothing
// on a path with no name led by `.` (§12), and under `case_insensitive` a
// letter's case changes nothing (§13); the root is never pruned, a child
// of a pruned directory neither matches nor is covered, and a child of a
// covered one matches (§15.2); `splitPrefix` gives a head and a body that
// answer as the pattern does (§19). The brace and tail stress cases skip
// them: there they cost much and catch nothing the other checks miss.
function ruleFailure(c) {
  if (c.cmd === "s" || c.stress) return null;
  const opts = { dot: c.dot, caseInsensitive: c.ci, __engine: NFA.has(c.cmd) ? "nfa" : undefined };
  const compile = (p, o) => {
    try {
      return compileMatcher(p, { ...opts, ...o });
    } catch {
      return null;
    }
  };
  const target = c.patterns ?? c.pat;
  const m = compile(target);
  const otherDot = compile(target, { dot: !c.dot });
  if (m === null || otherDot === null) return null;
  const negated = typeof target === "string" && /^(!!)*!(?!!)/.test(target);
  const body = negated ? compile(target.replace(/^!+/, "")) : null;
  const root = m.matchDir("");
  if (!root.mayMatchBelow()) return `the root is ${DIR_TOKEN[root.kind]}`;
  const paths = [c.input, ...(c.sample ?? [])];
  for (const p of paths) {
    const at = ` on ${JSON.stringify(p)}`;
    if (p !== "" && p.isWellFormed()) {
      const lit = compile(escape(p), { caseInsensitive: false });
      const alone = (q) =>
        WINDOWS ? q.replaceAll("\\", "/") === p.replaceAll("\\", "/") : q === p;
      const q = lit === null ? p : paths.find((q) => lit.match(q) !== alone(q));
      if (q !== undefined) {
        const said =
          lit === null ? "does not compile" : `answers ${lit.match(q)} on ${JSON.stringify(q)}`;
        return `escape(${JSON.stringify(p)}) ${said}`;
      }
    }
    const hit = m.match(p);
    if (body !== null && body.match(p) === hit) return `\`!P\` answers as \`P\`${at}`;
    if (!DOT_LED.test(p) && otherDot.match(p) !== hit) return `dot changes the answer${at}`;
    if (c.ci && m.match(flip(p)) !== hit) return `a flipped case changes the answer${at}`;
    const v = m.matchDir(p);
    const under = trimDir(p) === "" ? "" : trimDir(p) + "/";
    for (const x of ["q", ".h", "a/b"]) {
      const w = m.matchDir(under + x);
      const said = `${DIR_TOKEN[v.kind]}${at}, yet ${JSON.stringify(under + x)} is ${DIR_TOKEN[w.kind]}`;
      if (v.matchesAllBelow() && !w.matches()) return said;
      if (!v.mayMatchBelow() && (w.matches() || w.matchesAllBelow())) {
        return said;
      }
    }
  }
  if (typeof target === "string") {
    const s = splitPrefix(target);
    const said = `splitPrefix(${JSON.stringify(target)}) gives ${JSON.stringify(s)}`;
    const joined = compile((s.negated ? "!" : "") + escape(s.prefix) + s.rest);
    const rest = s.rest === "" ? null : compile(s.rest);
    if (joined === null || s.rest.startsWith("!") || (rest === null && s.rest !== "")) return said;
    if (rest !== null && splitPrefix(s.rest).prefix !== "") return `${said}: rest has a head`;
    for (const p of paths) {
      const at = ` on ${JSON.stringify(p)}`;
      const hit = m.match(p);
      if (joined.match(p) !== hit) return `${said}: joined back it answers ${!hit}${at}`;
      const inBody =
        p.startsWith(s.prefix) &&
        (rest === null ? p === s.prefix : rest.match(p.slice(s.prefix.length)));
      if (!c.ci && !WINDOWS && inBody !== (hit !== s.negated)) return `${said}: not the body${at}`;
    }
  }
  return null;
}

// A single pattern answers as the reference written from GLOB_SPEC does,
// error and place included: the one check a bug in both twins cannot pass.
// The reference knows `/` alone as a separator and no budget, and gives up
// past 512 expansions.
function referenceFailure(c) {
  if (c.cmd === "d" && !WINDOWS) return referenceDirFailure(c);
  if (c.cmd !== "m" || WINDOWS) return null;
  const js = jsResult(c);
  let want;
  try {
    const ref = compileRef(c.pat, { dot: c.dot, caseInsensitive: c.ci });
    if (ref === null) return null;
    want = ref(c.input) ? "match" : "no-match";
  } catch (e) {
    want = `err:${e.kind}${e.at === undefined ? "" : `@${e.at}`}`;
  }
  return js === want ? null : `the reference answers ${want}, JS ${js}`;
}

function referenceDirFailure(c) {
  const opts = { dot: c.dot, caseInsensitive: c.ci };
  let got;
  let ref;
  try {
    got = compileMatcher(c.pat, opts).matchDir(c.input).matches();
    ref = compileRefDir(c.pat, opts);
  } catch {
    return null;
  }
  if (ref === null || ref(c.input) === got) return null;
  return `the reference says the directory matches: ${!got}, JS ${got}`;
}

const failure = (c) => propertyFailure(c) ?? ruleFailure(c) ?? referenceFailure(c);

// By characters, folded as GLOB_SPEC §13 folds them: ASCII with ASCII,
// and past ASCII with past ASCII.
function underPrefix(prefixes, path, ci) {
  const p = [...path.toWellFormed()];
  const sep = (ch) => isSep(ch.charCodeAt(0));
  const same = (a, b) =>
    a === b ||
    (ci &&
      a < "\x80" === b < "\x80" &&
      new RegExp(`^\\u{${a.codePointAt(0).toString(16)}}$`, "iu").test(b));
  return prefixes.some((prefix) => {
    const x = [...prefix];
    if (x.length > p.length || (x.length < p.length && x.length > 0 && !sep(p[x.length]))) {
      return false;
    }
    return x.every((ch, i) => same(ch, p[i]) || (ch === "/" && sep(p[i])));
  });
}

function wireLine(c) {
  const f = `${c.dot ? 1 : 0}${c.ci ? 1 : 0}`;
  if (c.cmd === "s") return `s\t${f}\t${c.patterns.map(patternWire).join("\t")}`;
  if (UNION.has(c.cmd)) {
    return `${c.cmd}\t${f}\t${pathWire(c.input)}\t${c.patterns.map(patternWire).join("\t")}`;
  }
  return `${c.cmd}\t${f}\t${patternWire(c.pat)}\t${pathWire(c.input)}`;
}

function makeGen(seed) {
  const rnd = rng(seed);
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
  const chance = (p) => rnd() < p;
  const randint = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));

  // A token is at times a brace of a few tokens, or of one; a pattern
  // ends now and then in a broken tail, so that every parse error comes.
  const branch = () => {
    let s = "";
    for (let i = randint(0, 3); i > 0; i--) s += pick(PAT_TOKENS);
    return s;
  };
  const token = () => {
    const r = rnd();
    if (r < 0.07) return `{${Array.from({ length: randint(2, 3) }, branch).join(",")}}`;
    if (r < 0.1) return `{${branch()}}`;
    return pick(PAT_TOKENS);
  };
  const BROKEN = ["{", "[", "\\", "[a", "{a,", "{".repeat(33) + "a,b" + "}".repeat(33)];
  const genPattern = (maxTok) => {
    let s = "";
    const n = randint(1, maxTok);
    for (let i = 0; i < n; i++) s += token();
    if (chance(0.02)) s += pick(BROKEN);
    if (chance(0.3)) s = pick(["!", "!!", "/", ""]) + s;
    return s;
  };
  const compiles = (p) => {
    try {
      return compileMatcher(p) !== null;
    } catch {
      return false;
    }
  };
  const stripBang = (s) => {
    const t = s.replace(/^!+/, "");
    return t.length ? t : "a";
  };
  const genPath = (maxTok) => {
    let s = "";
    const n = randint(0, maxTok);
    for (let i = 0; i < n; i++) s += pick(PATH_TOKENS);
    return s;
  };

  // One member made of segments, and variants of it that swap one or two
  // of its literal segments for others of a few, or now and then a
  // segment for any; a path is an instance of one variant, at times with
  // one literal segment swapped.
  const LITERALS = ["a", "b", "c", "src", ".git", "A"];
  const SEGMENTS = ["*", "*.ts", "?", "**", "a*", "[ab]", "[aé]", "{a,b}", "*x", "*a*"];
  const genSegment = () => (chance(0.6) ? pick(LITERALS) : pick(SEGMENTS));
  // At times an empty segment, as in `a//b` or a trailing `/`.
  const withEmpty = (segs) => {
    if (chance(0.3)) segs.splice(randint(1, segs.length), 0, "");
    return segs;
  };
  const genVariants = () => {
    const base = Array.from({ length: randint(2, 5) }, genSegment);
    if (!base.some((s) => SEGMENTS.includes(s))) base[randint(0, base.length - 1)] = "*";
    withEmpty(base);
    const lits = base.flatMap((s, i) => (LITERALS.includes(s) ? [i] : []));
    const few = LITERALS.slice(0, randint(2, 3));
    return Array.from({ length: randint(2, 12) }, () => {
      const v = base.slice();
      for (let k = randint(1, 2); k > 0; k--) {
        if (lits.length > 0 && chance(0.85)) v[pick(lits)] = pick(few);
        else v[randint(0, v.length - 1)] = genSegment();
      }
      return v;
    });
  };
  const genSegments = () => withEmpty(Array.from({ length: randint(1, 5) }, genSegment)).join("/");
  // A line of up to eight segments: `**` often, names that repeat, and at
  // times a brace that may be empty, with a `**` beside or inside it, or
  // with everything below it.
  const lineSegment = () => {
    const r = rnd();
    if (r < 0.25) return "**";
    if (r < 0.7) return pick(["a", "b"]);
    if (r < 0.85) return genSegment();
    const branch = () => pick(["a", "b", "", "?", "a*"]);
    const b = `{${branch()},${branch()}}`;
    return pick([`${b}**`, `**${b}`, `{${b}**,b}`, `{**${b},b}`, `${b}{,/**}`]);
  };
  const genLine = () => Array.from({ length: randint(2, 8) }, lineSegment).join("/");
  const instance = (segs) => {
    const out = [];
    for (const s of segs) {
      if (s === "**") for (let k = randint(0, 2); k > 0; k--) out.push(pick(LITERALS));
      else if (LITERALS.includes(s)) out.push(chance(0.2) ? pick(LITERALS) : s);
      else {
        out.push(
          s
            .replace("{a,b}", pick(["a", "b", "c"]))
            .replace(/\[(.+?)\]/, (_, set) => pick([...set, "c"]))
            .replace("?", pick(["a", "q", ""]))
            .replace(/\*/g, () => pick(["", "q", "qx"])),
        );
      }
    }
    return out.join("/");
  };

  // An ignore list: members of the shapes real lists hold, over few names
  // and extensions, so that many of them share a key of the chain index;
  // `*/?/*` has no key at all, and `*a*` in any segment is searched for.
  // One list in seven may hold a member no chain walks.
  const NAMES = [
    "a",
    "b",
    "ab",
    "lib",
    "src",
    "tmp",
    "log",
    "bin",
    "A",
    "Lib",
    ".git",
    ".x",
    "é",
    "É",
  ];
  const EXTS = ["o", "a", "so", "log", "tmp", "ts", "tsx", "d", "so.1", "tar.gz", "O"];
  const name = () =>
    chance(0.5) ? pick(NAMES) : pick(NAMES) + pick(["", "-", "_", "."]) + pick(NAMES);
  const ext = () => pick(EXTS);
  const MEMBERS = [
    () => name(),
    () => `${name()}/${name()}`,
    () => `${name()}/${name()}/${name()}.${ext()}`,
    () => `**/${name()}`,
    () => `**/${name()}.${ext()}`,
    () => `*.${ext()}`,
    () => `**/*.${ext()}`,
    () => `${name()}/**/*.${ext()}`,
    () => `*.{${ext()},${ext()},${ext()}}`,
    () => `${name()}/**`,
    () => `${name()}/`,
    () => `**/${name()}/`,
    () => `**/${name()}/**`,
    () => `${name()}/**/${name()}/**`,
    () => `**/${name()}/${name()}/**`,
    () => `**/{${name()},${name()}}/**`,
    () => `**/${name()}/*.${ext()}`,
    () => `**/${name()}/**/*.${ext()}`,
    () => `${name()}/*/${name()}`,
    () => `${name()}/**/${name()}`,
    () => `${name()}*`,
    () => `**/${name()}*`,
    () => "._*",
    () => `**/*.${ext()}.*`,
    () => `**/*${pick(["-", "_", "."])}*.${ext()}`,
    () => `*-[0-9]*.${ext()}`,
    () => `**/${name()}?${name()}`,
    () => `**/*${name()}*/**`,
    () => `*${name()}*/**`,
    () => `${name()}*${name()}*`,
    () => `**/${name()}*${name()}*/**`,
    () => "*.[oa]",
    () => `[._]${name()}[a-c]*`,
    () => `**/${name()}[aé]`,
    () => "*/?/*",
  ];
  const ODD_MEMBERS = [
    () => `**/${name()}/**/${name()}/**/${name()}`,
    () => `{${name()},${name()}}*{.${ext()},.${ext()}?}`,
  ];
  const genList = () => {
    const odd = chance(0.15);
    const size = pick([20, 40, 70, 90, 130, 200, 300, 400]);
    return Array.from({ length: size }, () =>
      odd && chance(0.02) ? pick(ODD_MEMBERS)() : pick(MEMBERS)(),
    );
  };
  // An instance of a pattern: each brace at one of its branches, inner ones
  // first, then its wildcards filled, each `?` with one character, a class
  // with one of its characters (a negated one with `.` or `q`). A lone
  // surrogate is one character, U+FFFD.
  const fill = (pattern) => {
    let s = pattern;
    while (/\{[^{}]*\}/.test(s)) s = s.replace(/\{([^{}]*)\}/, (_, b) => pick(b.split(",")));
    return s.replace(/\*\*\/?|\*|\?+|\[[^\]]*\]/g, (token) => {
      if (token === "**/")
        return Array.from({ length: randint(0, 3) }, () => name() + "/").join("");
      if (token === "**") return Array.from({ length: randint(0, 3) }, name).join("/");
      if (token === "*") return pick(["", "q", "qx", "0", "a-1b", "x.y", ".h"]);
      if (token[0] === "?") {
        let out = "";
        for (let i = 0; i < token.length; i++) {
          out += pick(["a", "-", "Q", ".", "é", "É", "中", "\uD800", "🎉"]);
        }
        return out;
      }
      const chars = Array.from(token.slice(1, -1));
      return chars[0] === "!" || chars[0] === "^" ? pick([".", "q"]) : (pick(chars) ?? "]");
    });
  };
  // At times one character added or dropped, so that the path just misses.
  const nearMiss = (path) => {
    if (path.length === 0 || !chance(0.3)) return path;
    const k = randint(0, path.length - 1);
    if (chance(0.5)) return path.slice(0, k) + path.slice(k + 1);
    return path.slice(0, k) + pick(["a", ".", "/", "A"]) + path.slice(k);
  };
  // A path for a list or a line: an instance of one member or names at
  // random, at times with one segment changed, added, dropped or made the
  // last, or in upper case.
  const listPath = (patterns) => {
    const segs = chance(0.75)
      ? fill(pick(patterns)).split("/")
      : Array.from({ length: randint(1, 5) }, name);
    if (chance(0.4)) {
      const k = randint(0, segs.length - 1);
      const how = randint(0, 5);
      if (how === 0) segs[k] = name();
      else if (how === 1) segs.splice(k, 0, name());
      else if (how === 2) segs.splice(k, 1);
      else if (how === 3) segs.splice(k + 1);
      else if (how === 4) segs[k] += pick(["x", ".", "~", ".o"]);
      else segs[k] = pick([".", "_"]) + segs[k];
    }
    const path = segs.join("/");
    return chance(0.1) ? path.toUpperCase() : path;
  };

  // A directory case gets paths filled in from its patterns, and half the
  // time its directory is one of them cut at a `/`, so that some of those
  // paths lie below it.
  const withSample = (c) => {
    const patterns = (c.patterns ?? [c.pat]).map(stripBang);
    c.sample = Array.from({ length: 4 }, () => fill(pick(patterns)));
    if (c.ci) c.sample = c.sample.map((p) => (chance(0.5) ? flip(p) : p));
    const path = pick(c.sample);
    const cuts = [...path.matchAll(/\//g)].map((m) => m.index);
    if (cuts.length > 0 && chance(0.5)) c.input = path.slice(0, pick(cuts));
    return c;
  };

  const CROSS = [
    "{a,b,/}",
    "{/,a,}",
    "{x/,y*,}",
    "{?,/,}",
    "{a*,b/}",
    "{,/}",
    "{a/,}",
    "{a/,b?/,*}",
  ];
  const stress = () => {
    const dot = chance(0.5);
    const ci = chance(0.5);
    const kind = randint(0, 3);
    if (kind === 0) {
      const pat = genPattern(3) + pick(CROSS).repeat(randint(26, 48)) + genPattern(3);
      const cmd = pick(["m", "m", "n", "d", "s"]);
      const sample = Array.from({ length: 4 }, () => fill(stripBang(pat)));
      if (cmd === "s") return { cmd, dot, ci, patterns: [stripBang(pat)], sample };
      return { cmd, dot, ci, pat, input: chance(0.5) ? genPath(12) : sample[0], stress: true };
    }
    if (kind === 1) {
      const tail = Array.from({ length: randint(60, 130) }, () =>
        pick(["a", "*", "?", "a*", "[ab]"]),
      );
      const pat = pick(["", "a/"]) + "**/" + tail.join("/");
      const input = Array.from({ length: randint(1, 160) }, () => pick(["a", "b", "ab"])).join("/");
      return { cmd: pick(["d", "d", "m", "n"]), dot, ci, pat, input, stress: true };
    }
    const e = ext();
    const nm = pick(NAMES);
    const skewed = [
      () => `${name()}/${name()}*/**/*.${e}`,
      () => `${name()}*/${name()}/*.${e}`,
      () => `${nm}/${name()}/*${name()}`,
    ];
    const patterns = Array.from({ length: randint(90, 300) }, () =>
      chance(0.8) ? pick(skewed)() : pick(MEMBERS)(),
    );
    return { cmd: pick(["u", "un", "ud"]), dot, ci, input: listPath(patterns), patterns };
  };

  const gen = () => {
    if (MODE === "x" || (MODE === "all" && chance(0.02))) return stress();
    const cmd =
      MODE === "big"
        ? pick(["u", "un", "ud"])
        : MODE === "all"
          ? pick(["m", "m", "m", "n", "d", "d", "u", "un", "ud", "s"])
          : MODE;
    const dot = chance(0.5);
    const ci = chance(0.5);
    const scale = chance(0.05) ? 4 : 1;
    if (cmd === "s") {
      if (chance(0.5)) {
        const variants = genVariants();
        const sample = Array.from({ length: 4 }, () => instance(pick(variants)));
        return { cmd, dot, ci, patterns: variants.map((v) => v.join("/")), sample };
      }
      const k = chance(0.5) ? 1 : randint(2, 5);
      const patterns =
        k === 1 ? [genPattern(10)] : Array.from({ length: k }, () => stripBang(genPattern(6)));
      const sample = Array.from({ length: 4 }, () => fill(stripBang(pick(patterns))));
      return { cmd, dot, ci, patterns, sample };
    }
    if (UNION.has(cmd) && (MODE === "big" || chance(0.1))) {
      const patterns = genList();
      return { cmd, dot, ci, input: listPath(patterns), patterns };
    }
    if (UNION.has(cmd) && chance(0.5)) {
      const variants = genVariants();
      const input = instance(pick(variants));
      return { cmd, dot, ci, input, patterns: variants.map((v) => v.join("/")) };
    }
    if (!UNION.has(cmd) && chance(0.2)) {
      const pat = genLine();
      const names = Array.from({ length: randint(1, 6) }, () => pick(["a", "b"]));
      return { cmd, dot, ci, pat, input: chance(0.5) ? listPath([pat]) : names.join("/") };
    }
    const input = genPath(8 * scale);
    if (cmd === "d" && chance(0.5)) return { cmd, dot, ci, pat: genSegments(), input };
    if (!UNION.has(cmd)) {
      const pat = genPattern(10 * scale);
      if (!chance(0.5)) return { cmd, dot, ci, pat, input };
      const near = nearMiss(fill(stripBang(pat)));
      return { cmd, dot, ci, pat, input: ci && chance(0.5) ? flip(near) : near };
    }
    // One bad member fails the whole list, so in four lists of five a member
    // is drawn again until it compiles alone. One list in twenty gets a
    // negated member, which fails it too (GLOB_SPEC §16.1).
    const k = randint(2, 10);
    const valid = chance(0.8);
    const patterns = [];
    for (let i = 0; i < k; i++) {
      let p = stripBang(genPattern(6 * scale));
      while (valid && !compiles(p)) p = stripBang(genPattern(6 * scale));
      patterns.push(p);
    }
    if (chance(0.05)) {
      const i = randint(0, k - 1);
      patterns[i] = "!" + patterns[i];
    }
    return { cmd, dot, ci, input, patterns };
  };
  return () => {
    const c = gen();
    return DIR.has(c.cmd) ? withSample(c) : c;
  };
}

// Built once and then run as itself: `cargo run` takes 75 ms to start,
// and the shrinker runs Rust a thousand times.
const DIFFTEST = (() => {
  const args = ["build", "--quiet", "--profile", "fuzz", "-p", "difftest", "--message-format=json"];
  const r = spawnSync("cargo", args, { encoding: "utf8", maxBuffer: 1 << 26, cwd: ROOT });
  const bin = r.stdout
    .split("\n")
    .filter((l) => l.startsWith("{"))
    .map((l) => JSON.parse(l).executable)
    .find(Boolean);
  if (r.status !== 0 || bin === undefined) {
    console.error(`[fuzz] building difftest failed (status=${r.status})`);
    console.error(r.stderr);
    process.exit(2);
  }
  return bin;
})();

function runRust(cases) {
  const r = spawnSync(DIFFTEST, [], {
    input: cases.map(wireLine).join("\n") + "\n",
    encoding: "utf8",
    maxBuffer: 1 << 30,
  });
  if (r.status !== 0) {
    console.error(`[fuzz] rust harness failed (status=${r.status})`);
    console.error(r.stderr);
    process.exit(2);
  }
  const out = r.stdout.split("\n").filter((x) => x.length > 0);
  if (out.length !== cases.length) {
    console.error(
      `[fuzz] COUNT MISMATCH js=${cases.length} rust=${out.length} — protocol bug, not a real divergence`,
    );
    process.exit(2);
  }
  return out;
}

function runSeed(seed) {
  const gen = makeGen(seed);
  const first = CASE ?? 0;
  const cases = Array.from({ length: first + (CASE === null ? COUNT : 1) }, () => gen()).slice(
    first,
  );
  const jsResults = cases.map(jsResult);
  const rustResults = runRust(cases);

  let diff = 0;
  const samples = [];
  for (let i = 0; i < jsResults.length; i++) {
    if (jsResults[i] !== rustResults[i]) {
      diff++;
      if (samples.length < MAX_SAMPLES)
        samples.push({ c: cases[i], seed, i: first + i, js: jsResults[i], rust: rustResults[i] });
    }
  }
  let failed = 0;
  for (const [i, c] of cases.entries()) {
    const why = failure(c);
    if (why === null) continue;
    failed++;
    if (samples.length < MAX_SAMPLES) samples.push({ c, seed, i: first + i, why });
  }
  return { seed, n: jsResults.length, diff, failed, samples };
}

// Smaller cases: a run of members or samples, or of the characters of a
// pattern, a member or the path, left out; longer runs first.
function* smaller(c) {
  function* cut(list, min) {
    for (let size = list.length >> 1 || 1; size >= 1; size >>= 1) {
      for (let at = 0; at + size <= list.length; at += size) {
        if (list.length - size >= min) yield list.toSpliced(at, size);
      }
    }
  }
  if (c.patterns) for (const patterns of cut(c.patterns, 1)) yield { ...c, patterns };
  if (c.sample) for (const sample of cut(c.sample, 1)) yield { ...c, sample };
  if (c.pat !== undefined) for (const s of cut([...c.pat], 0)) yield { ...c, pat: s.join("") };
  for (const [k, p] of (c.patterns ?? []).entries()) {
    for (const s of cut([...p], 0)) yield { ...c, patterns: c.patterns.with(k, s.join("")) };
  }
  if (c.input !== undefined)
    for (const s of cut([...c.input], 0)) yield { ...c, input: s.join("") };
}

// The first failure made small: it takes the first smaller case that still
// fails, until none does or 30 s are up. Candidates go to Rust a hundred at
// a time.
function shrink(s) {
  const until = Date.now() + 30_000;
  const failing = (batch) => {
    if (s.why !== undefined) return batch.find((t) => failure(t) !== null);
    const rs = runRust(batch);
    return batch.find((t, k) => jsResult(t) !== rs[k]);
  };
  for (let c = s.c; ;) {
    const cands = [...smaller(c)];
    let next;
    for (let at = 0; next === undefined && at < cands.length && Date.now() < until; at += 100)
      next = failing(cands.slice(at, at + 100));
    if (next === undefined) {
      const why = s.why === undefined ? undefined : failure(c);
      return { c, seed: s.seed, i: s.i, why, js: jsResult(c), rust: runRust([c])[0] };
    }
    c = next;
  }
}

function describe({ c, seed, i, js, rust, why }) {
  const what =
    c.cmd === "s" ? "" : ` ${DIR.has(c.cmd) ? "dir" : "path"}=${JSON.stringify(c.input)}`;
  const desc = `${c.patterns ? `patterns=${JSON.stringify(c.patterns)}` : `pattern=${JSON.stringify(c.pat)}`}${what}`;
  const got = why === undefined ? `js=${js}  rust=${rust}` : `property: ${why}`;
  return `  [${c.cmd}] seed=${seed} case=${i} ${desc} dot=${c.dot} ci=${c.ci}  ${got}`;
}

console.log(`[fuzz] mode=${MODE} count=${COUNT} seeds=[${SEEDS[0]}..${SEEDS[SEEDS.length - 1]}]`);
const t0 = Date.now();
let totalDiff = 0;
let totalFailed = 0;
let totalN = 0;
const allSamples = [];
for (const seed of SEEDS) {
  const res = runSeed(seed);
  totalDiff += res.diff;
  totalFailed += res.failed;
  totalN += res.n;
  console.log(
    `  seed=${res.seed} n=${res.n} divergences=${res.diff} property failures=${res.failed}`,
  );
  for (const s of res.samples) if (allSamples.length < MAX_SAMPLES) allSamples.push(s);
}
const dt = ((Date.now() - t0) / 1000).toFixed(1);

if (totalDiff + totalFailed > 0) {
  console.log(`\n--- samples (first ${MAX_SAMPLES}) ---`);
  for (const s of allSamples) console.log(describe(s));
  const [s] = allSamples;
  if (s !== undefined) {
    console.log(`\n--- the first, shrunk (for up to 30 s) ---\n${describe(shrink(s))}`);
    console.log(`  replay: node scripts/fuzz.mjs --mode ${MODE} --seed ${s.seed} --case ${s.i}`);
  }
  console.log(
    `\n✗ ${totalDiff}/${totalN} JS↔Rust divergences, ${totalFailed} property failures in ${dt}s`,
  );
  process.exit(1);
}

console.log(
  `\n✓ JS and Rust agree on all ${totalN} generated cases, and the properties and spec rules hold (${dt}s)`,
);
