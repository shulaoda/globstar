import {
  EL_LIT,
  EL_WILD,
  EL_JOIN,
  EL_PIECE,
  INNER,
  elemAnySeg,
  elemNamesDir,
  elemSatisfiable,
  exact,
  isGlobstar,
  elemNullable,
  ACCEPT,
} from "./graph.js";
import { asciiLower, cmpFolded, ctz32, litEq, nextSep } from "../bytes.js";
import { bitSet } from "./bits.js";
import { wildConsumes } from "./wild.js";
import { dirMatch } from "../../dir-match.js";

export const NFA_SMALL = 0;
const NFA_SPARSE = 1;

const MAX_COVER_SEGMENTS = 64;

function layout(graph) {
  const elems = graph.elems;
  return {
    elems,
    n: elems.length,
    succs: graph.linear ? null : graph.succs,
    start: graph.linear ? [0] : graph.start,
  };
}

export function anyNfa(graph, ci) {
  return graph.glue === null && graph.elems.length + 1 <= 32
    ? denseNfa(graph)
    : sparseNfa(graph, ci);
}

function denseNfa(graph) {
  const { elems, n, succs, start } = layout(graph);
  const accept = n;
  const after = [];
  for (let s = 0; s <= n; s++) after.push(0);
  let reach1 = 0;
  let below = 0;
  let names = 0;
  let wild = 0;
  const addTarget = (c, t) => {
    if (t === ACCEPT) return c | (1 << accept);
    if (elems[t].kind === EL_JOIN) return c | after[t];
    if (elemNullable(elems[t])) c |= after[t];
    return c | (1 << t);
  };
  for (let i = n - 1; i >= 0; i--) {
    const el = elems[i];
    let c = 0;
    if (succs === null) c = addTarget(c, i + 1 < n ? i + 1 : ACCEPT);
    else for (const t of succs[i]) c = addTarget(c, t);
    const longer = (c & reach1) !== 0;
    if (elemSatisfiable(el) && (longer || (c & (1 << accept)) !== 0)) {
      reach1 |= 1 << i;
      if (longer || el.litStr !== "") below |= 1 << i;
    }
    if (elemNamesDir(el) && (c & (1 << accept)) !== 0) names |= 1 << i;
    if (elemAnySeg(el)) wild |= 1 << i;
    after[i] = isGlobstar(el) ? c | (1 << i) : c;
  }
  after[accept] = wild;
  let init = 0;
  for (const t of start) init = addTarget(init, t);
  return { kind: NFA_SMALL, after: exact(after), init, accept, below, names };
}

function sparseNfa(graph, ci) {
  const { elems, n, succs, start } = layout(graph);
  const glue = graph.glue;
  const succOf = (p) => (p === n ? start : succs === null ? null : succs[p]);
  const glued = (t) => elems[t].kind === EL_PIECE && elems[t].entry === INNER;
  const eachSucc = (p, f) => {
    const list = succOf(p);
    if (list === null) f(p + 1 < n ? p + 1 : ACCEPT);
    else for (const t of list) if (t === ACCEPT || !glued(t)) f(t);
  };
  const accept = n;

  const base = n + 1;
  const level = new Uint8Array(n);
  const below = new Uint8Array(2 * n + 2);
  const quiet = new Uint8Array(n);
  const names = new Uint8Array(2 * n + 2);
  let good = null;
  let empty = null;
  for (let i = n - 1; i >= 0; i--) {
    let next = 0;
    eachSucc(i, (t) => {
      next = Math.max(next, t === ACCEPT ? 1 : level[t]);
      if (t === ACCEPT || (elemNullable(elems[t]) && quiet[t] === 1)) quiet[i] = 1;
    });
    const e = elems[i];
    if (e.kind === EL_PIECE) {
      good ??= new Uint8Array(glue.kinds.length);
      empty ??= new Uint8Array(glue.kinds.length);
      if (glue.reach(i, next > 0, false, good) && e.entry !== INNER) level[i] = 3;
      if (glue.reach(i, quiet[i] === 1, true, empty) && e.entry !== INNER) names[i] = 1;
    } else {
      if (elemNamesDir(e) && quiet[i] === 1) names[i] = 1;
      if (e.kind === EL_JOIN) level[i] = next;
      else if (next > 0 && elemSatisfiable(e)) level[i] = next === 1 && e.litStr === "" ? 2 : 3;
    }
    if (level[i] === 3) below[i] = 1;
  }

  const key = (t) => (ci ? asciiLower(elems[t].litStr) : elems[t].litStr);
  const litAt = new Int32Array(n + 2);
  const otherAt = new Int32Array(n + 2);
  const nullEnd = new Int32Array(n + 1);
  const ends = new Uint8Array(n + 1);
  const lits = [];
  const litKeys = [];
  const others = [];
  for (let p = 0; p <= n; p++) {
    litAt[p] = lits.length;
    otherAt[p] = others.length;
    const litPos = [];
    const rest = [];
    eachSucc(p, (t) => {
      if (t === ACCEPT) {
        ends[p] = 1;
        return;
      }
      if (below[t]) below[base + p] = 1;
      if (names[t]) names[base + p] = 1;
      if (elems[t].kind === EL_LIT) litPos.push(t);
      else if (elemNullable(elems[t])) others.push(t);
      else rest.push(t);
    });
    nullEnd[p] = others.length;
    for (const t of rest) others.push(t);
    const keys = litPos.map(key);
    const order = litPos.map((_, i) => i);
    order.sort((a, b) => (keys[a] < keys[b] ? -1 : keys[a] > keys[b] ? 1 : litPos[a] - litPos[b]));
    for (const i of order) {
      lits.push(litPos[i]);
      litKeys.push(keys[i]);
    }
  }
  litAt[n + 1] = lits.length;
  otherAt[n + 1] = others.length;
  return {
    kind: NFA_SPARSE,
    n,
    litAt,
    lits: Int32Array.from(lits),
    litKeys: exact(litKeys),
    otherAt,
    others: Int32Array.from(others),
    nullEnd,
    ends,
    below,
    names,
    accept,
    glue,
    scratch: null,
  };
}

export function nfaMatches(m, str) {
  const nfa = m.nfa;
  if (nfa.kind === NFA_SPARSE) return sparseHas(nfaRunSparse(m, str), nfa.accept);
  return (nfaRun(m, str) & (1 << nfa.accept)) !== 0;
}

export function nfaDir(m, str) {
  const nfa = m.nfa;
  const root = str.length === 0;
  let matches;
  let mayBelow;
  let all;
  if (nfa.kind === NFA_SPARSE) {
    const active = root ? initSparse(nfa) : nfaRunSparse(m, str);
    matches = root ? m.isMatch(str) : sparseHas(active, nfa.accept) || sparseAny(nfa.names, active);
    mayBelow = root || sparseAny(nfa.below, active);
    all = m.dot && mayBelow && coversBelowSparse(m, active);
  } else {
    const active = root ? nfa.init : nfaRun(m, str);
    matches = root
      ? m.isMatch(str)
      : (active & (1 << nfa.accept)) !== 0 || (active & nfa.names) !== 0;
    mayBelow = root || (active & nfa.below) !== 0;
    all = m.dot && mayBelow && coversBelow(m, active);
  }
  return dirMatch(matches, mayBelow, all);
}

function nfaRun(m, str) {
  const nfa = m.nfa;
  let active = nfa.init;
  let pos = 0;
  for (;;) {
    if (active === 0) return 0;
    let end = nextSep(str, pos);
    const last = end === -1;
    if (last) end = str.length;
    active = nfaStep(m, nfa, active, str, pos, end);
    if (last) return active;
    pos = end + 1;
  }
}

function nfaStep(m, nfa, active, str, s0, e0) {
  const elems = m.elems;
  const after = nfa.after;
  const ci = m.ci;
  let next = 0;
  const segDotLed = e0 !== s0 && str.charCodeAt(s0) === 0x2e;
  const absorbOk = m.dot || !segDotLed;
  let bits = active & ~(1 << nfa.accept);
  while (bits !== 0) {
    const s = ctz32(bits);
    bits &= bits - 1;
    const e = elems[s];
    let consumes;
    switch (e.kind) {
      case EL_LIT:
        consumes = litEq(e.litStr, str, s0, e0, ci);
        break;
      case EL_WILD:
        consumes = wildConsumes(m, e.wild, str, s0, e0);
        break;
      default:
        consumes = absorbOk;
    }
    if (consumes) next |= after[s];
  }
  return next;
}

function coversBelow(m, active) {
  const { after, accept } = m.nfa;
  const wild = after[accept];
  active &= wild;
  for (let step = Math.min(after.length, MAX_COVER_SEGMENTS); step >= 0; step--) {
    let next = 0;
    for (let bits = active; bits !== 0; bits &= bits - 1) next |= after[ctz32(bits)];
    if ((next & (1 << accept)) === 0) return false;
    next &= wild;
    if (next === active) return true;
    active = next;
  }
  return false;
}

function sparseScratch(nfa) {
  if (nfa.scratch === null) nfa.scratch = { a: newSet(nfa), b: newSet(nfa) };
  return nfa.scratch;
}

const newSet = (nfa) => ({ items: [], len: 0, stamp: new Int32Array(2 * nfa.n + 2), gen: 1 });

function clearSet(set) {
  set.len = 0;
  if (++set.gen === 0x7fffffff) {
    set.stamp.fill(0);
    set.gen = 1;
  }
}

function addTo(set, i) {
  if (set.stamp[i] === set.gen) return false;
  set.stamp[i] = set.gen;
  set.items[set.len++] = i;
  return true;
}

const sparseHas = (set, i) => set.stamp[i] === set.gen;

function enterSparse(nfa, p, next) {
  const base = nfa.n + 1;
  let i = next.len;
  if (!addTo(next, base + p)) return;
  while (i < next.len) {
    const item = next.items[i++];
    if (item < base) continue;
    const q = item - base;
    if (nfa.ends[q]) addTo(next, nfa.accept);
    for (let k = nfa.otherAt[q]; k < nfa.nullEnd[q]; k++) addTo(next, base + nfa.others[k]);
  }
}

function fireSparse(m, nfa, s, next) {
  if (isGlobstar(m.elems[s])) addTo(next, s);
  enterSparse(nfa, s, next);
}

function initSparse(nfa) {
  const { a } = sparseScratch(nfa);
  clearSet(a);
  enterSparse(nfa, nfa.n, a);
  return a;
}

function nfaRunSparse(m, str) {
  const nfa = m.nfa;
  const scratch = sparseScratch(nfa);
  let active = initSparse(nfa);
  let next = scratch.b;
  let pos = 0;
  for (;;) {
    if (active.len === 0) return active;
    let end = nextSep(str, pos);
    const last = end === -1;
    if (last) end = str.length;
    stepSparse(m, nfa, active, next, str, pos, end);
    const t = active;
    active = next;
    next = t;
    if (last) return active;
    pos = end + 1;
  }
}

function stepSparse(m, nfa, active, next, str, s0, e0) {
  clearSet(next);
  const ci = m.ci;
  const base = nfa.n + 1;
  const absorbOk = m.dot || e0 === s0 || str.charCodeAt(s0) !== 0x2e;
  const items = active.items;
  let entries = null;
  for (let k = 0, n = active.len; k < n; k++) {
    const item = items[k];
    if (item < base) {
      if (item !== nfa.accept && absorbOk) fireSparse(m, nfa, item, next);
      continue;
    }
    const p = item - base;
    const hi = nfa.litAt[p + 1];
    let lo = nfa.litAt[p];
    let top = hi;
    while (lo < top) {
      const mid = (lo + top) >>> 1;
      if (cmpFolded(nfa.litKeys[mid], str, s0, e0, ci) < 0) lo = mid + 1;
      else top = mid;
    }
    for (; lo < hi && cmpFolded(nfa.litKeys[lo], str, s0, e0, ci) === 0; lo++) {
      fireSparse(m, nfa, nfa.lits[lo], next);
    }
    for (let k = nfa.otherAt[p]; k < nfa.otherAt[p + 1]; k++) {
      const s = nfa.others[k];
      const e = m.elems[s];
      let consumes = false;
      switch (e.kind) {
        case EL_LIT:
          consumes = litEq(e.litStr, str, s0, e0, ci);
          break;
        case EL_WILD:
          consumes = wildConsumes(m, e.wild, str, s0, e0);
          break;
        case EL_JOIN:
          break;
        case EL_PIECE:
          bitSet((entries ??= nfa.glue.set()), e.entry);
          break;
        default:
          consumes = absorbOk;
      }
      if (consumes) fireSparse(m, nfa, s, next);
    }
  }
  if (entries !== null) {
    nfa.glue.exits(entries, str, s0, e0, m.dot, m.byteOnly, (q) => fireSparse(m, nfa, q, next));
  }
}

function sparseAny(mask, set) {
  for (let k = 0; k < set.len; k++) if (mask[set.items[k]]) return true;
  return false;
}

function coversBelowSparse(m, active) {
  const nfa = m.nfa;
  const scratch = sparseScratch(nfa);
  let next = active === scratch.a ? scratch.b : scratch.a;
  const base = nfa.n + 1;
  const limit = Math.min(nfa.n + 1, MAX_COVER_SEGMENTS) + 1;
  for (let step = 0; step <= limit; step++) {
    clearSet(next);
    let entries = null;
    for (let k = 0; k < active.len; k++) {
      const item = active.items[k];
      if (item < base) {
        if (item !== nfa.accept) fireSparse(m, nfa, item, next);
        continue;
      }
      const p = item - base;
      for (let k = nfa.otherAt[p]; k < nfa.otherAt[p + 1]; k++) {
        const s = nfa.others[k];
        const e = m.elems[s];
        if (elemAnySeg(e)) fireSparse(m, nfa, s, next);
        else if (e.kind === EL_PIECE) bitSet((entries ??= nfa.glue.set()), e.entry);
      }
    }
    if (entries !== null) nfa.glue.anyExits(entries, (node) => fireSparse(m, nfa, node, next));
    if (!sparseHas(next, nfa.accept)) return false;
    if (next.len === active.len && sameSet(next, active)) return true;
    const t = active;
    active = next;
    next = t;
  }
  return false;
}

function sameSet(a, b) {
  for (let k = 0; k < a.len; k++) if (!sparseHas(b, a.items[k])) return false;
  return true;
}
