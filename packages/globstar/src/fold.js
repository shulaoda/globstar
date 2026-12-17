import { RUNS } from "./fold-table.js";
import { N_BRACE, N_CLASS, N_CONCAT, N_LITERAL, brace, concat, klass, lit } from "./parse/ast.js";
import { charLength, codePoint } from "./utf8.js";
import { merge } from "./engine/segment/bits.js";

function run(c) {
  let lo = 0;
  let hi = RUNS.length / 4;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (RUNS[mid * 4 + 1] < c) lo = mid + 1;
    else hi = mid;
  }
  return lo * 4;
}

function next(c) {
  const k = run(c);
  if (k === RUNS.length || c < RUNS[k]) return -1;
  return RUNS[k + 3] === 1 ? RUNS[k] + ((c - RUNS[k]) ^ 1) : c + RUNS[k + 2];
}

function cases(c) {
  const out = [c];
  for (let x = next(c); x !== -1 && x !== c; x = next(x)) out.push(x);
  return out;
}

const hasCases = (c) => c >= 0x80 && next(c) !== -1;

export function hasCased(str) {
  for (let i = 0, n = 1; i < str.length; i += n) {
    n = charLength(str.charCodeAt(i)) || 1;
    if (n > 1 && hasCases(codePoint(str, i, n))) return true;
  }
  return false;
}

export function expand(n) {
  if (n.tag === N_LITERAL) {
    if (!hasCased(n.str)) return n;
    const pieces = spell(n.str);
    return pieces.length === 1 ? pieces[0] : concat(pieces);
  }
  if (n.tag === N_CLASS) {
    const ranges = close(n.ranges);
    return ranges === null ? n : klass(n.neg, ranges);
  }
  if (n.tag === N_CONCAT) {
    const kids = n.children.map(expand);
    if (kids.every((k, i) => k === n.children[i])) return n;
    return concat(kids.flatMap((k) => (k.tag === N_CONCAT ? k.children : [k])));
  }
  if (n.tag === N_BRACE) {
    const kids = n.branches.map(expand);
    return kids.every((k, i) => k === n.branches[i]) ? n : brace(kids);
  }
  return n;
}

function spell(str) {
  const out = [];
  let from = 0;
  for (let i = 0, n = 1; i < str.length; i += n) {
    n = charLength(str.charCodeAt(i)) || 1;
    const c = n > 1 ? codePoint(str, i, n) : 0;
    if (!hasCases(c)) continue;
    if (i > from) out.push(lit(str.slice(from, i)));
    from = i + n;
    out.push(
      klass(
        false,
        cases(c).map((x) => ({ lo: x, hi: x })),
      ),
    );
  }
  if (str.length > from) out.push(lit(str.slice(from)));
  return out;
}

function close(ranges) {
  let set = merge(ranges.map(({ lo, hi }) => [lo, hi]));
  let changed = false;
  for (;;) {
    const held = ([lo, hi]) => {
      let i = 0;
      for (let j = set.length; i < j;) {
        const mid = (i + j) >> 1;
        if (set[mid][1] < lo) i = mid + 1;
        else j = mid;
      }
      return i < set.length && set[i][0] <= lo && hi <= set[i][1];
    };
    const found = [];
    for (const [lo, hi] of set) {
      for (let k = run(lo); k < RUNS.length && RUNS[k] <= hi; k += 4) {
        const first = RUNS[k];
        const from = Math.max(lo, first);
        const to = Math.min(hi, RUNS[k + 1]);
        const image =
          RUNS[k + 3] === 1
            ? [from - ((from - first) % 2), to + 1 - ((to - first) % 2)]
            : [from + RUNS[k + 2], to + RUNS[k + 2]];
        if (!held(image)) found.push(image);
      }
    }
    if (found.length === 0) break;
    set = merge(set.concat(found));
    changed = true;
  }
  return changed ? set.map(([lo, hi]) => ({ lo, hi })) : null;
}
