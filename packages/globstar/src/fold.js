import { RUNS } from "./fold-table.js";
import { N_BRACE, N_CLASS, N_CONCAT, N_LITERAL, brace, concat, klass, lit } from "./parse/ast.js";
import { charLength, codePoint } from "./utf8.js";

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
  return RUNS[k + 3] === 1 && (c - RUNS[k]) % 2 === 1 ? c - RUNS[k + 2] : c + RUNS[k + 2];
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
    const added = close(n.ranges);
    return added.length === 0 ? n : klass(n.neg, [...n.ranges, ...added]);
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
  const has = (c) => ranges.some(({ lo, hi }) => lo <= c && c <= hi);
  const added = new Set();
  for (const { lo, hi } of ranges) {
    for (let k = run(lo); k < RUNS.length && RUNS[k] <= hi; k += 4) {
      for (let c = Math.max(lo, RUNS[k]); c <= Math.min(hi, RUNS[k + 1]); c++) {
        for (const x of cases(c)) if (!has(x)) added.add(x);
      }
    }
  }
  return [...added].sort((a, b) => a - b).map((x) => ({ lo: x, hi: x }));
}
