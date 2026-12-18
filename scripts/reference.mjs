// A reference matcher written from GLOB_SPEC.md (posix Seps = {/}):
// parse (§4, §5, §8, §10), expand braces as token lists (§10.1), judge
// each `**` on its expansion (§9.1), and build one RegExp per expansion
// over the path's characters, a lone surrogate read as U+FFFD (§2.1, §7,
// §9, §12, §13). Error offsets count bytes of UTF-8 (§6). A directory
// matches as §15.2 and §15.3 have it.
class RefError extends Error {
  constructor(kind, at) {
    super(kind);
    this.kind = kind;
    this.at = at;
  }
}
const LIT = 0,
  SEP = 1,
  ANY = 2,
  STAR = 3,
  CLASS = 4,
  BRACE = 5;

function parse(pattern) {
  const b = Buffer.from(pattern, "utf8");
  if (b.length === 0) throw new RefError("Empty");
  if (b.length > 65536) throw new RefError("TooLong");
  let pos = 0;
  while (b[pos] === 0x21) pos++;
  const negated = pos % 2 === 1;
  if (pos === b.length) throw new RefError("Empty");
  // The character at `pos`, as its code point.
  const char = () => {
    const c = b[pos];
    const n = c < 0x80 ? 1 : c < 0xe0 ? 2 : c < 0xf0 ? 3 : 4;
    pos += n;
    return b.toString("utf8", pos - n, pos).codePointAt(0);
  };
  const seq = (depth, inBrace) => {
    const out = [];
    while (pos < b.length) {
      const c = b[pos];
      if (inBrace && (c === 0x2c || c === 0x7d)) break;
      if (c === 0x5c) {
        if (pos + 1 === b.length) throw new RefError("TrailingBackslash");
        if (b[pos + 1] === 0x2f) throw new RefError("EscapedSeparator", pos);
        pos++;
        out.push({ t: LIT, c: char() });
      } else if (c === 0x5b) out.push(cls());
      else if (c === 0x7b) out.push(...brace(depth + 1));
      else if (c === 0x2a) {
        let n = 0;
        while (b[pos] === 0x2a) {
          n++;
          pos++;
        }
        out.push({ t: STAR, n });
      } else if (c === 0x3f) {
        out.push({ t: ANY });
        pos++;
      } else if (c === 0x2f) {
        out.push({ t: SEP });
        pos++;
      } else out.push({ t: LIT, c: char() });
    }
    return out;
  };
  const classChar = (start) => {
    if (pos >= b.length) throw new RefError("UnterminatedClass", start);
    if (b[pos] === 0x5c) {
      pos++;
      if (pos >= b.length) throw new RefError("TrailingBackslash");
    }
    const c = char();
    if (c === 0x2f) throw new RefError("UnterminatedClass", start);
    return c;
  };
  const cls = () => {
    const start = pos++;
    let neg = false;
    if (b[pos] === 0x21 || b[pos] === 0x5e) {
      neg = true;
      pos++;
    }
    const ranges = [];
    for (let first = true; ; first = false) {
      if (b[pos] === 0x5d && !first) {
        pos++;
        return { t: CLASS, neg, ranges };
      }
      const at = pos;
      const lo = classChar(start);
      if (b[pos] === 0x2d && pos + 1 < b.length && b[pos + 1] !== 0x5d) {
        pos++;
        const hi = classChar(start);
        if (hi < lo) throw new RefError("InvalidRange", at);
        ranges.push([lo, hi]);
      } else ranges.push([lo, lo]);
    }
  };
  // A brace is a list of branches; one with no comma is the literal `{`, its content, `}` (§10.4).
  const brace = (depth) => {
    const start = pos++;
    if (depth > 32) throw new RefError("BraceNestingTooDeep");
    const branches = [seq(depth, true)];
    while (b[pos] === 0x2c) {
      pos++;
      branches.push(seq(depth, true));
    }
    if (b[pos] !== 0x7d) throw new RefError("UnterminatedBrace", start);
    pos++;
    if (branches.length === 1) return [{ t: LIT, c: 0x7b }, ...branches[0], { t: LIT, c: 0x7d }];
    return [{ t: BRACE, branches }];
  };
  const body = seq(0, false);
  return { negated, body };
}

// Every expansion as a flat token list; null past `limit` expansions.
function expand(tokens, limit) {
  let acc = [[]];
  for (const tok of tokens) {
    if (tok.t !== BRACE) {
      for (const e of acc) e.push(tok);
      continue;
    }
    const alts = [];
    for (const br of tok.branches) {
      const sub = expand(br, limit);
      if (sub === null) return null;
      alts.push(...sub);
    }
    if (acc.length * alts.length > limit) return null;
    const next = [];
    for (const e of acc) for (const a of alts) next.push([...e, ...a]);
    acc = next;
  }
  return acc;
}

const isLetter = (c) => (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);
const hex = (c) => `\\u{${c.toString(16)}}`;
// Under `ci`, a character past ASCII matches the characters past ASCII
// that Unicode simple case folding maps to the same one, which is what an
// `(?i:…)` group compares with the `u` flag (§13). Two of them fold to
// ASCII letters, the Kelvin sign to `k` and `ſ` to `s`, and §13 keeps
// those apart: they match only themselves, and no other folds to ASCII.
// (No lookahead marks a character past ASCII: V8 14.6 answers some
// regexes with one and a few `(?i:…)` groups wrongly.)
const FOLDS_TO_ASCII = [0x17f, 0x212a];
const pastAscii = (re, ci) => (ci ? `(?i:${re})` : re);
// A class as a RegExp: its ASCII members one by one (letters in both cases
// under `ci`), its ranges past ASCII, and never a `/` (§8.2).
function charSet(tok, ci) {
  const has = (c) => tok.ranges.some(([lo, hi]) => lo <= c && c <= hi);
  let s = "";
  for (let c = 0; c < 0x80; c++) {
    if (c !== 0x2f && (has(c) || (ci && isLetter(c) && has(c ^ 0x20)))) s += hex(c);
  }
  let wide = "";
  let exact = "";
  for (const [lo, hi] of tok.ranges) {
    let from = Math.max(lo, 0x80);
    for (const c of ci ? FOLDS_TO_ASCII : []) {
      if (c < from || c > hi) continue;
      if (from < c) wide += `${hex(from)}-${hex(c - 1)}`;
      exact += hex(c);
      from = c + 1;
    }
    if (from <= hi) wide += `${hex(from)}-${hex(hi)}`;
  }
  const parts = [s && `[${s}]`, wide && pastAscii(`[${wide}]`, ci), exact && `[${exact}]`];
  const alts = parts.filter(Boolean);
  if (tok.neg) return alts.length === 0 ? "[^/]" : `(?!${alts.join("|")})[^/]`;
  return alts.length === 0 ? "(?!)" : `(?:${alts.join("|")})`;
}

function regexOf(exp, dot, ci) {
  // §9.1: a run of exactly two stars owns a segment when a `/` or an end is on each side.
  let re = "";
  let segStart = true;
  for (let i = 0; i < exp.length; i++) {
    const tok = exp[i];
    const before = i === 0 || exp[i - 1].t === SEP;
    const after = i + 1 === exp.length || exp[i + 1].t === SEP;
    const protect = !dot && segStart ? "(?!\\.)" : "";
    if (tok.t === STAR && tok.n === 2 && before && after) {
      const seg = dot ? "[^/]*" : "(?:(?!\\.)[^/]*)";
      if (i + 1 === exp.length) re += `(?:${seg}(?:/${seg})*)`; // L(**) = Σ*
      else {
        re += `(?:${seg}/)*`;
        i++;
      } // L(**/) = ε or ends in /
      segStart = true;
      continue;
    }
    if (tok.t === LIT) {
      const c = tok.c;
      if (ci && isLetter(c)) re += `[${hex(c | 0x20)}${hex(c & ~0x20)}]`;
      else re += c >= 0x80 && !FOLDS_TO_ASCII.includes(c) ? pastAscii(hex(c), ci) : hex(c);
      segStart = false;
    } else if (tok.t === SEP) {
      re += "/";
      segStart = true;
    } else if (tok.t === ANY) {
      re += protect + "[^/]";
      segStart = false;
    } else if (tok.t === STAR) {
      // A star at a protected segment start cannot begin with a dot (§12).
      re += protect + "[^/]*";
      segStart = false;
    } else if (tok.t === CLASS) {
      re += (tok.neg ? protect : "") + charSet(tok, ci);
      segStart = false;
    }
  }
  return re;
}

function regexOfAll(exps, dot, ci) {
  const src = exps.map((e) => `(?:${regexOf(e, dot, ci)})`).join("|");
  return new RegExp(`^(?:${src})$`, "su");
}

export function compileRef(pattern, { dot = true, caseInsensitive = false } = {}, limit = 512) {
  const { negated, body } = parse(pattern);
  const exps = expand(body, limit);
  if (exps === null) return null;
  const re = regexOfAll(exps, dot, caseInsensitive);
  return (path) => re.test(path.toWellFormed()) !== negated;
}

// Whether a directory matches (§15.2): its path does, or `d/` does with
// its last, empty name left by a written `/` or a globstar. An expansion
// whose last segment is stars alone, not a globstar, takes no empty name
// there, so that segment is read as `?*`. Trailing `/`s are dropped,
// and a path of them alone keeps one (§15.3).
export function compileRefDir(pattern, { dot = true, caseInsensitive = false } = {}, limit = 512) {
  const { negated, body } = parse(pattern);
  const exps = expand(body, limit);
  if (exps === null) return null;
  const minus = (exp) => {
    let from = exp.length;
    while (from > 0 && exp[from - 1].t !== SEP) from--;
    const last = exp.slice(from);
    const globstar = last.length === 1 && last[0].n === 2;
    if (last.length === 0 || globstar || !last.every((t) => t.t === STAR)) return exp;
    return [...exp.slice(0, from), { t: ANY }, { t: STAR, n: 1 }];
  };
  const whole = regexOfAll(exps, dot, caseInsensitive);
  const named = regexOfAll(exps.map(minus), dot, caseInsensitive);
  return (path) => {
    const dir = path.toWellFormed().replace(/(?<=[^])\/+$/, "");
    const hit = whole.test(dir) || (dir !== "" && named.test(dir + "/"));
    return hit !== negated;
  };
}
