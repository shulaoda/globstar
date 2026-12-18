import {
  brace,
  nullable,
  N_BRACE,
  N_CLASS,
  N_CONCAT,
  N_GLOBSTAR,
  N_LITERAL,
  N_SEPARATOR,
  STAR_NODE,
  seq,
} from "../../parse/ast.js";
import { hasEscapedSep } from "../bytes.js";
import {
  WK_AFFIX,
  NEVER_LEN,
  GlueNfa,
  compileWild,
  concatLits,
  makeWild,
  wildNamesDir,
} from "./wild.js";

export const EL_LIT = 0;
export const EL_WILD = 1;
export const EL_G0 = 2;
export const EL_G1 = 3;
export const EL_JOIN = 4;
export const EL_PIECE = 5;

export const INNER = -1;

export const ACCEPT = -1;
const START = -2;

const B_START = 0;
const B_SEP = 1;
const B_CUT = 2;

export const room = (weight) => Math.max(4 * weight, 1 << 16);

const COPY_COST = 4;

const LINEAR_GROUPS = 16;

export const isGlobstar = (e) => e.kind === EL_G0 || e.kind === EL_G1;
export const elemNullable = (e) => e.kind === EL_G0 || e.kind === EL_JOIN;

export const elemSatisfiable = (e) =>
  e.kind === EL_WILD ? e.wild.minLen !== NEVER_LEN : e.kind !== EL_JOIN && e.kind !== EL_PIECE;
export const elemAnySeg = (e) =>
  e.kind === EL_WILD ? e.wild.anySeg : e.kind === EL_G0 || e.kind === EL_G1;
export const elemNamesDir = (e) =>
  e.kind === EL_LIT
    ? e.litStr === ""
    : e.kind === EL_WILD
      ? wildNamesDir(e.wild)
      : e.kind === EL_G0 || e.kind === EL_G1;

export function exact(a) {
  return a.slice();
}

function makeElem(kind, litStr, wild) {
  return { kind, litStr, wild };
}
const G0_ELEM = makeElem(EL_G0, null, null);
const G1_ELEM = makeElem(EL_G1, null, null);
const JOIN_ELEM = makeElem(EL_JOIN, null, null);

export function buildGraph(body, { linear: plain, weight }, dot, ci) {
  const union = body.tag === N_BRACE;
  const linear = plain && !union;
  if (!linear) {
    if (union) body.branches.forEach(regroup);
    else regroup(body);
  }
  const builder = new Builder(dot, ci, linear, weight);
  const groups = union
    ? builder.walkBranches(body.branches, [groupAtStart()])
    : builder.walk(seq(body), [groupAtStart()]);
  for (const g of groups) builder.endPattern(g);
  return builder.finish(weight);
}

export function survey(nodes) {
  const out = { boundaries: 0, linear: true, weight: 0 };
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node.tag === N_SEPARATOR || node.tag === N_GLOBSTAR) {
      out.boundaries++;
      out.weight++;
      continue;
    }
    if (node.tag !== N_BRACE) {
      out.weight += nodeWeight(node);
      continue;
    }
    const nextTo = nodes[i + 1]?.tag === N_GLOBSTAR || nodes[i - 1]?.tag === N_GLOBSTAR;
    if (nextTo && nullable(node)) out.linear = false;
    const before = out.boundaries;
    out.weight++;
    for (const b of node.branches) {
      const inner = survey(seq(b));
      out.boundaries += inner.boundaries;
      out.weight += Math.max(1, inner.weight);
    }
    if (out.boundaries > before) out.linear = false;
  }
  return out;
}

function nodeWeight(node) {
  if (node.tag === N_LITERAL) return node.str.length;
  if (node.tag === N_CLASS) return 1 + node.ranges.length;
  if (node.tag !== N_BRACE) return 1;
  let w = 1;
  for (const b of node.branches) {
    let branch = 0;
    for (const n of seq(b)) branch += nodeWeight(n);
    w += Math.max(1, branch);
  }
  return w;
}

function makeGroup(tails, boundary, segment, pendingGlobstar, maybeGlobstar, shadow) {
  return { tails, boundary, segment, pendingGlobstar, maybeGlobstar, shadow };
}
const groupAtStart = () => makeGroup([START], B_START, [], false, false, false);
const forkGroup = (g) =>
  makeGroup(
    g.tails.slice(),
    g.boundary,
    g.segment.slice(),
    g.pendingGlobstar,
    g.maybeGlobstar,
    g.shadow,
  );

const inSegment = (g) => g.boundary === B_CUT || g.segment.length > 0;

function continueFrom(g, id, boundary) {
  g.tails.length = 0;
  g.tails.push(id);
  g.boundary = boundary;
  g.pendingGlobstar = false;
}

function nodeEqual(a, b) {
  if (a === b) return true;
  if (a.tag !== b.tag) return false;
  switch (a.tag) {
    case N_LITERAL:
      return a.str === b.str;
    case N_CLASS:
      return classEqual(a, b);
    case N_BRACE:
      return nodesEqual(a.branches, b.branches);
    case N_CONCAT:
      return nodesEqual(a.children, b.children);
    default:
      return true;
  }
}

const nodesEqual = (a, b) => a.length === b.length && a.every((n, i) => nodeEqual(n, b[i]));

function classEqual(a, b) {
  if (a.neg !== b.neg || a.ranges.length !== b.ranges.length) return false;
  return a.ranges.every((x, i) => x.lo === b.ranges[i].lo && x.hi === b.ranges[i].hi);
}

const agrees = (o, g) =>
  o.boundary === g.boundary &&
  o.pendingGlobstar === g.pendingGlobstar &&
  o.maybeGlobstar === g.maybeGlobstar &&
  o.shadow === g.shadow &&
  nodesEqual(o.segment, g.segment);

const flagsKey = (g) =>
  `${g.boundary},${g.pendingGlobstar ? 1 : 0}${g.maybeGlobstar ? 1 : 0}${g.shadow ? 1 : 0}`;

function groupKey(g) {
  let key = flagsKey(g);
  for (const n of g.segment) key += n.tag === N_LITERAL ? `|${n.str}` : `|#${n.tag}`;
  return key;
}

function wholeKey(g) {
  let key = flagsKey(g);
  for (const n of g.segment) key += nodeKey(n);
  return key;
}

function nodeKey(n) {
  switch (n.tag) {
    case N_LITERAL:
      return `|${n.str.length}:${n.str}`;
    case N_CLASS:
      return `|${n.neg ? "!" : ""}[${n.ranges.map((r) => `${r.lo}-${r.hi}`).join(",")}]`;
    case N_BRACE:
      return `|{${n.branches.length}${n.branches.map(nodeKey).join("")}`;
    case N_CONCAT:
      return `|(${n.children.length}${n.children.map(nodeKey).join("")}`;
    default:
      return `|#${n.tag}`;
  }
}

const mergedGroups = () => ({ groups: [], index: null, whole: false });

const keyOf = (merged, g) => (merged.whole ? wholeKey(g) : groupKey(g));

function mergeGroup(merged, g) {
  const n = merged.groups.length;
  let found = -1;
  let refile = false;
  if (n < LINEAR_GROUPS) {
    found = merged.groups.findIndex((o) => agrees(o, g));
  } else {
    if (merged.index === null) indexGroups(merged);
    const key = keyOf(merged, g);
    const bucket = merged.index.get(key);
    found = bucket?.find((i) => agrees(merged.groups[i], g)) ?? -1;
    if (bucket === undefined) merged.index.set(key, [n]);
    else if (found === -1) {
      bucket.push(n);
      refile = !merged.whole && bucket.length > LINEAR_GROUPS;
    }
  }
  if (found === -1) merged.groups.push(g);
  else for (const t of g.tails) merged.groups[found].tails.push(t);
  if (refile) {
    merged.whole = true;
    indexGroups(merged);
  }
}

function indexGroups(merged) {
  merged.index = new Map();
  merged.groups.forEach((o, i) => {
    const key = keyOf(merged, o);
    const bucket = merged.index.get(key);
    if (bucket === undefined) merged.index.set(key, [i]);
    else bucket.push(i);
  });
}

function memoKey(kind, lit, tails, glued) {
  let h = Math.imul(0x811c9dc5 ^ (kind * 2 + (glued ? 1 : 0)), 0x01000193);
  if (lit !== null) {
    h = Math.imul(h ^ lit.length, 0x01000193);
    for (let i = 0; i < lit.length; i++) h = Math.imul(h ^ lit.charCodeAt(i), 0x01000193);
  }
  h = Math.imul(h ^ tails.length, 0x01000193);
  for (let i = 0; i < tails.length; i++) h = Math.imul(h ^ tails[i], 0x01000193);
  return h >>> 2;
}

function sameTails(at, tails) {
  if (typeof at === "number") return tails.length === 1 && tails[0] === at;
  if (at.length !== tails.length) return false;
  for (let i = 0; i < at.length; i++) if (at[i] !== tails[i]) return false;
  return true;
}

class Builder {
  constructor(dot, ci, linear, weight) {
    this.elems = [];
    this.succs = [];
    this.start = [];
    this.ends = [];
    this.linear = linear;
    this.memo = linear ? null : new Map();
    this.glued = null;
    this.pieces = [];
    this.room = room(weight);
    this.suffixPool = room(weight);
    this.dot = dot;
    this.ci = ci;
  }

  finish(weight) {
    for (const t of this.ends) {
      const next = t === START ? this.start : this.succs[t];
      if (next.at(-1) !== ACCEPT) next.push(ACCEPT);
    }
    if (this.succs.some((next) => next.length === 0)) {
      const live = (next) => next.filter((t) => t === ACCEPT || this.succs[t].length > 0);
      for (let i = this.succs.length - 1; i >= 0; i--) this.succs[i] = live(this.succs[i]);
      this.start = live(this.start);
    }
    let glue = null;
    if (this.glued !== null) {
      const n = this.elems.length;
      const glued = new Uint8Array(n);
      this.glued.forEach((v, i) => (glued[i] = v));
      for (let i = n - 1; i >= 0; i--) {
        if (
          glued[i] === 1 &&
          this.elems[i].kind === EL_JOIN &&
          !this.succs[i].some((t) => t !== ACCEPT && glued[t] === 1)
        ) {
          glued[i] = 0;
        }
      }
      if (glued.includes(1)) {
        glue = new GlueNfa(this.elems, this.succs, glued, this.pieces, this.ci);
      }
    }
    return {
      elems: exact(this.elems),
      succs: this.succs,
      start: this.start,
      linear: this.linear,
      weight,
      glue,
    };
  }

  emit(elem, tails, glued) {
    if (this.linear) {
      this.elems.push(elem);
      return this.elems.length - 1;
    }
    const key = elem.kind === EL_WILD ? -1 : memoKey(elem.kind, elem.litStr, tails, glued);
    const found = key === -1 ? undefined : this.memo.get(key);
    if (
      found !== undefined &&
      found.kind === elem.kind &&
      found.lit === elem.litStr &&
      found.glued === glued &&
      sameTails(found.at, tails)
    ) {
      return found.id;
    }
    const id = this.elems.length;
    this.elems.push(elem);
    this.succs.push([]);
    if (glued) {
      if (this.glued === null) this.glued = [];
      this.glued[id] = 1;
    }
    for (const t of tails) (t === START ? this.start : this.succs[t]).push(id);
    if (key !== -1 && found === undefined) {
      const at = tails.length === 1 ? tails[0] : tails.slice();
      this.memo.set(key, { kind: elem.kind, lit: elem.litStr, at, glued, id });
    }
    return id;
  }

  endAfter(from) {
    if (!this.linear) this.ends.push(from);
  }

  joinTails(g) {
    const tails = g.tails;
    if (tails.length < 2) return;
    tails.sort((a, b) => a - b);
    let n = 1;
    for (let i = 1; i < tails.length; i++) if (tails[i] !== tails[n - 1]) tails[n++] = tails[i];
    tails.length = n;
    if (n < 2) return;
    const id = this.emit(JOIN_ELEM, tails, g.boundary === B_CUT);
    tails.length = 0;
    tails.push(id);
  }

  walkBranches(branches, groups) {
    let held = 0;
    for (const g of groups) for (const n of g.segment) held += nodeWeight(n);
    if (!this.afford((branches.length - 1) * held)) groups = this.cutAll(groups);
    for (const g of groups) this.joinTails(g);
    const merged = mergedGroups();
    for (const branch of branches) {
      for (const g of this.walk(seq(branch), groups.map(forkGroup))) mergeGroup(merged, g);
    }
    return merged.groups;
  }

  walk(nodes, groups) {
    for (const node of nodes) {
      switch (node.tag) {
        case N_BRACE:
          groups = crosses(node)
            ? this.walkBranches(node.branches, groups)
            : this.push(groups, node);
          break;
        case N_SEPARATOR:
          groups = this.closeSegments(groups);
          break;
        case N_GLOBSTAR:
          if (groups.some((g) => g.shadow && g.maybeGlobstar)) {
            groups = groups.filter((g) => !(g.shadow && g.maybeGlobstar));
          }
          for (const g of groups) {
            if (g.maybeGlobstar || inSegment(g)) {
              this.append(g, STAR_NODE);
            } else {
              g.maybeGlobstar = true;
            }
          }
          break;
        default:
          groups = this.push(groups, node);
      }
    }
    return groups;
  }

  push(groups, node) {
    const empty = nullable(node);
    let copies = 0;
    for (const g of groups) if (!g.shadow) copies++;
    if (copies < groups.length && !empty) groups = groups.filter((g) => !g.shadow);
    if (copies > 1 && !this.afford((copies - 1) * nodeWeight(node))) {
      groups = this.cutAll(groups);
    }
    let shadows = null;
    for (const g of groups) {
      if (g.shadow) continue;
      if (empty && !inSegment(g)) (shadows ??= []).push(this.shadow(g));
      this.append(g, node);
    }
    return shadows === null ? groups : groups.concat(shadows);
  }

  shadow(g) {
    this.joinTails(g);
    const s = forkGroup(g);
    s.shadow = true;
    return s;
  }

  append(g, node) {
    this.emitPendingGlobstar(g);
    if (g.maybeGlobstar) {
      g.maybeGlobstar = false;
      g.segment.push(STAR_NODE);
    }
    g.segment.push(node);
  }

  emitPendingGlobstar(g) {
    if (!g.pendingGlobstar) return;
    this.joinTails(g);
    continueFrom(g, this.emit(G0_ELEM, g.tails, false), B_SEP);
  }

  cut(g) {
    if (g.segment.length === 0) return;
    continueFrom(g, this.emitSegment(g, true), B_CUT);
    g.segment = [];
  }

  cutAll(groups) {
    const merged = mergedGroups();
    for (const g of groups) {
      this.cut(g);
      mergeGroup(merged, g);
    }
    return merged.groups;
  }

  afford(weight) {
    const units = weight * COPY_COST;
    if (units > this.room) return false;
    this.room -= units;
    return true;
  }

  closeSegments(groups) {
    let joined = null;
    const starred = [null, null, null];
    for (const g of groups) {
      if (g.shadow && !g.maybeGlobstar) {
        g.tails.length = 0;
        continue;
      }
      let into;
      if (g.maybeGlobstar) {
        g.maybeGlobstar = false;
        g.shadow = false;
        g.pendingGlobstar = true;
        into = starred[g.boundary];
        if (into === null) starred[g.boundary] = g;
      } else {
        if (g.boundary !== B_CUT || g.segment.length > 0) {
          this.emitPendingGlobstar(g);
          continueFrom(g, this.emitSegment(g, false), B_SEP);
        }
        g.segment = [];
        g.boundary = B_SEP;
        into = joined;
        if (into === null) joined = g;
      }
      if (into === null) continue;
      for (const t of g.tails) into.tails.push(t);
      g.tails.length = 0;
    }
    return groups.filter((g) => g.tails.length > 0);
  }

  endPattern(g) {
    if (g.shadow && !g.maybeGlobstar) return;
    if (g.maybeGlobstar) {
      const elem = g.boundary === B_START ? G0_ELEM : G1_ELEM;
      this.joinTails(g);
      this.endAfter(this.emit(elem, g.tails, false));
    } else if (g.boundary === B_CUT && g.segment.length === 0) {
      for (const t of g.tails) this.endAfter(t);
    } else {
      this.emitPendingGlobstar(g);
      this.endAfter(this.emitSegment(g, false));
    }
  }

  emitSegment(g, cut) {
    this.joinTails(g);
    const elem = this.compileSegment(g.segment);
    const wild = elem.kind === EL_WILD;
    const glued = g.boundary === B_CUT;
    const id = this.emit(elem, g.tails, glued);
    if (wild && (glued || cut)) this.pieces[id] = g.segment.slice();
    return id;
  }

  compileSegment(tokens) {
    if (tokens.some((n) => n.tag === N_LITERAL && hasEscapedSep(n.str))) {
      return makeElem(EL_WILD, null, makeWild(WK_AFFIX, { minLen: NEVER_LEN, variable: false }));
    }
    for (const n of tokens) {
      if (n.tag !== N_LITERAL)
        return makeElem(EL_WILD, null, compileWild(tokens, this.dot, this.ci, this));
    }
    return makeElem(EL_LIT, concatLits(tokens, tokens.length), null);
  }
}

function regroup(node) {
  if (node.tag === N_CONCAT) node.children.forEach(regroup);
  if (node.tag !== N_BRACE || !node.branches.some(crosses)) return;
  node.branches.forEach(regroup);
  const at = node.branches.findIndex((b) => !crosses(b));
  if (at === -1) return;
  const within = node.branches.filter((b) => !crosses(b));
  node.branches = node.branches.filter(crosses);
  node.branches.splice(at, 0, within.length === 1 ? within[0] : brace(within));
}

function crosses(node) {
  switch (node.tag) {
    case N_SEPARATOR:
    case N_GLOBSTAR:
      return true;
    case N_BRACE:
      return node.branches.some(crosses);
    case N_CONCAT:
      return node.children.some(crosses);
    default:
      return false;
  }
}
