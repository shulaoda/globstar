export class DirMatch {
  #matches;
  #mayBelow;
  #allBelow;

  constructor(kind, matches, mayBelow, allBelow) {
    this.kind = kind;
    this.#matches = matches;
    this.#mayBelow = mayBelow;
    this.#allBelow = allBelow;
    Object.freeze(this);
  }

  matches() {
    return this.#matches;
  }

  mayMatchBelow() {
    return this.#mayBelow;
  }

  matchesAllBelow() {
    return this.#allBelow;
  }
}

export const MATCH = new DirMatch("Match", true, false, false);
export const PRUNED = new DirMatch("Pruned", false, false, false);
export const DESCEND = new DirMatch("Descend", false, true, false);
const DESCEND_AND_MATCH = new DirMatch("DescendAndMatch", true, true, false);
const DESCEND_ALL = new DirMatch("DescendAll", false, true, true);
const DESCEND_ALL_AND_MATCH = new DirMatch("DescendAllAndMatch", true, true, true);

export function dirMatch(matches, mayBelow, allBelow) {
  if (allBelow) return matches ? DESCEND_ALL_AND_MATCH : DESCEND_ALL;
  if (mayBelow) return matches ? DESCEND_AND_MATCH : DESCEND;
  return matches ? MATCH : PRUNED;
}
