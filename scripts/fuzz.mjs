#!/usr/bin/env node
// Matcher fuzzer: random patterns and paths go through the JS matcher and
// the Rust one (`tools/difftest`, optimized but with debug assertions and
// overflow checks), and both must give the same answer.
//
// Three more checks run on the JS side: what must hold for any pattern
// (`propertyFailure`), rules of GLOB_SPEC that are cheap to check
// (`ruleFailure`), and the answers of a matcher written from the spec alone
// (`referenceFailure`).
//
//   node scripts/fuzz.mjs                       # 50,000 mixed cases, seed 1
//   node scripts/fuzz.mjs --seed 99 --count 200000
//   node scripts/fuzz.mjs --seeds 1-20          # one run per seed
//   node scripts/fuzz.mjs --mode m              # one kind of case, see below
//   node scripts/fuzz.mjs --mode m --seed 7 --case 42   # one case again
//
// A failure prints its seed and case, and the first one is made small.
//
// The kinds of `--mode`:
//
//   m, n    is_match, and the same on the NFA alone
//   d       match_dir
//   u, un   is_match of a union, and the same on the NFA alone
//   ud      match_dir of a union
//   s       static_prefixes
//   big     u, un and ud on ignore lists
//   x       the stress lane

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

// Mostly what the twins could read differently: classes, braces, `**` in
// every position, escapes, stray closers, characters past ASCII. One brace
// has 17 branches: past 16 the suffix check keeps only the ending they share.
// All of it is valid UTF-8, since a Rust pattern is a `&str`.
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
  "{a,b,c,d,e,f,g,h,i,j,k,l,m,n,o,p,q}",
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
// In these JS strings `\xHH` is a character, not a byte. A lone surrogate
// goes to Rust as U+FFFD, which is how the JS package must read it
// (GLOB_SPEC §2.1). The backtick is the character before `a`.
const PATH_TOKENS = [
  "`",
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

// The escapes that `tools/difftest` reads.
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

// What `tools/difftest` prints for each `DirMatch` kind.
const DIR_TOKEN = {
  Match: "match",
  Pruned: "pruned",
  Descend: "descend",
  DescendAndMatch: "descend-match",
  DescendAll: "descend-all",
  DescendAllAndMatch: "descend-all-match",
};

// When `matchDir` says that everything below a directory matches, each of
// these must match there (GLOB_SPEC §15.5).
const TAILS = ["q", "Q", ".h", ".", "..", "x.ts", "é", "É", "a/b", ".git/x/y", "a/../b"];

// On Windows `\` is a separator in a path too (GLOB_SPEC §2.2).
const WINDOWS = process.platform === "win32";
const isSep = (b) => b === 0x2f || (WINDOWS && b === 0x5c);
const DOT_LED = WINDOWS ? /(^|[/\\])\./ : /(^|\/)\./;
// A path below a directory goes on with non-empty segments, so `src//x` does
// not count as one below `src` (GLOB_SPEC §15.2).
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

// What must hold for any pattern, on the paths of the case:
//
// - A union matches when one of its members does (GLOB_SPEC §16).
// - Static prefixes come in byte order and none lies under another. Every
//   path that matches lies under one of them (§17).
// - A directory matches when its path does. `matchDir` rules out what is
//   below only when none of it matches, and says that all of it matches only
//   when it does (§15).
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
    // When its path matches `P`, a directory matches `P` and not `!P`.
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

// Swaps the case of each letter whose other case is one character, and on
// the same side of ASCII (GLOB_SPEC §13). `ß` does not become `SS`, and the
// Kelvin sign does not become `k`.
const flip = (p) =>
  p.replace(/\p{L}/gu, (ch) => {
    const to = ch === ch.toLowerCase() ? ch.toUpperCase() : ch.toLowerCase();
    const same = [...to].length === 1 && to < "\x80" === ch < "\x80";
    return same && new RegExp(`^${to}$`, "iu").test(ch) ? to : ch;
  });

// Rules of GLOB_SPEC that are cheap to check:
//
// - `!P` answers the opposite of `P` (§11.1).
// - `dot` changes nothing on a path without a name that starts with `.`
//   (§12).
// - Under `case_insensitive` the case of a letter changes nothing (§13).
// - Something may always match below the root. What `matchDir` says about
//   everything below a directory also holds for the directories in it (§15).
// - `escape(p)` matches `p` alone (§18).
// - The parts that `splitPrefix` gives answer as the pattern does (§19).
//
// Prefix cases skip them. So do the stress cases with a long brace or tail,
// where they are slow and find nothing that the other checks miss.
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

// A single pattern must answer as `reference.mjs` does, with the same error
// at the same place. Only this check can find a bug that both twins share.
// The reference takes only `/` as a separator, so it does not run on
// Windows, and it gives up past 512 expansions.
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

// Whether `path` lies under one of `prefixes`. Under `ci`, characters match
// as in GLOB_SPEC §13: ASCII with ASCII, and past ASCII with past ASCII.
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

  // A token is sometimes a brace of random branches, and a pattern sometimes
  // ends in a broken tail, so that every parse error comes up.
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

  // A union of variants of one pattern, each with one or two segments
  // changed. Such members are factored together. `??*{a,}` is read by an NFA
  // and takes no name of one character.
  const LITERALS = ["a", "b", "c", "src", ".git", "A"];
  const SEGMENTS = ["*", "*.ts", "?", "**", "a*", "[ab]", "[aé]", "{a,b}", "*x", "*a*", "??*{a,}"];
  const genSegment = () => (chance(0.6) ? pick(LITERALS) : pick(SEGMENTS));
  // Sometimes adds an empty segment, as in `a//b` or a trailing `/`.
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
  // A pattern of up to eight segments: many `**`s among names that repeat, so
  // that what stands between two `**`s has several places to match, and
  // braces that may be empty, with a `**` beside or inside them.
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
  // A path that a variant should often match.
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

  // An ignore list of 20 to 400 members, in the shapes real lists hold. The
  // names and extensions are few, so that many members share a key of the
  // chain index. `*/?/*` has no key, and the key of `*a*` is searched for.
  // `/a/b` starts with an empty segment.
  // One list in seven may also hold an odd member, with more `**`s than a
  // chain takes or with a brace on each side of a `*`.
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
    () => `/${name()}/${name()}`,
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
  // Fills a pattern in to a path that it should often match: takes one branch
  // of each brace, inner braces first, then puts text in place of each
  // wildcard. A lone surrogate counts as one character, U+FFFD.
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
  // Sometimes adds or drops one character, so that the path just misses.
  const nearMiss = (path) => {
    if (path.length === 0 || !chance(0.3)) return path;
    const k = randint(0, path.length - 1);
    if (chance(0.5)) return path.slice(0, k) + path.slice(k + 1);
    return path.slice(0, k) + pick(["a", ".", "/", "A"]) + path.slice(k);
  };
  // A path for a list or a line: one member filled in, or random names.
  // Sometimes one segment is changed, added or dropped, and sometimes the
  // whole path is in upper case.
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

  // A directory case gets four paths filled in from its patterns. Half the
  // time its directory is one of them cut at a `/`, so that the path lies
  // below it.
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
  // The stress lane: cases past the sizes where the engine changes its method.
  // A brace that crosses `/` many times in a row, so that segments are cut
  // into pieces. A long tail behind `**/`. A list where one key of the chain
  // index holds more than 64 members.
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
    // One bad member fails the whole list, so in four lists of five each
    // member is drawn until it compiles. One list in twenty gets a negated
    // member, which fails it too (GLOB_SPEC §16.1).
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

// Built once and run directly: the shrinker starts it many times, and
// `cargo run` is slow to start.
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

// Smaller versions of a case. Each leaves out a run of its members, of its
// samples, or of the characters of a pattern or the path, longer runs first.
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

// Makes a failure small: takes the first smaller case that still fails, and
// goes on from there until none does or 30 s are up. The candidates go to
// Rust a hundred at a time.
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
