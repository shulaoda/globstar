import assert from "node:assert/strict";
import { compileMatcher } from "../src/glob.js";

const SEGMENTS = [
  "a",
  "b",
  "ab",
  "*",
  "?",
  "a*",
  "*a",
  "[ab]",
  "[!a]",
  ".a",
  "{a,b}",
  "{a,*}",
  "**",
  ".*",
];
const CORE = ["a", "b", "*", "?", "[ab]", ".a", "{a,b}", "**"];
const PSEG = ["a", "b", "ab", "c", ".a"];

function enumerate(segs, depth) {
  const out = [];
  const idx = Array.from({ length: depth }, () => 0);
  for (;;) {
    out.push(idx.map((i) => segs[i]).join("/"));
    let d = depth;
    for (;;) {
      if (d === 0) return out;
      d--;
      idx[d]++;
      if (idx[d] < segs.length) break;
      idx[d] = 0;
    }
  }
}

const patterns = [...enumerate(SEGMENTS, 1), ...enumerate(SEGMENTS, 2), ...enumerate(CORE, 3)];
const universe = [...enumerate(PSEG, 1), ...enumerate(PSEG, 2), ...enumerate(PSEG, 3)];

function naming(pattern) {
  const star = (s) => s !== "" && s !== "**" && /^\*+$/.test(s);
  const minus = (seg) => {
    if (seg.startsWith("{") && seg.endsWith("}")) {
      const alts = seg.slice(1, -1).split(",");
      return `{${alts.map((a) => (star(a) ? "?*" : a)).join(",")}}`;
    }
    return star(seg) ? "?*" : seg;
  };
  const cut = pattern.lastIndexOf("/");
  return cut < 0 ? minus(pattern) : `${pattern.slice(0, cut)}/${minus(pattern.slice(cut + 1))}`;
}

const allBelow = (matcher, dir, set = universe) => set.every((s) => matcher.match(`${dir}/${s}`));

function assertPrefixesCover(matcher, paths, matched) {
  const prefixes = matcher.staticPrefixes();
  paths.forEach((path, i) => {
    if (!matched[i]) return;
    const ok = prefixes.some((q) => q === "" || path === q || path.startsWith(q + "/"));
    assert.ok(ok, `${JSON.stringify(path)} starts with none of ${JSON.stringify(prefixes)}`);
  });
}

const isBelow = (child, dir) =>
  child.length > dir.length && child[dir.length] === "/" && child.startsWith(dir);

function check(pats, paths, dot, ci, set = universe) {
  const below = paths.map((d) => {
    const out = [];
    for (let j = 0; j < paths.length; j++) if (isBelow(paths[j], d)) out.push(j);
    return out;
  });

  let cases = 0;
  for (const pattern of pats) {
    const opts = { dot, caseInsensitive: ci };
    const def = compileMatcher(pattern, opts);
    const nfa = compileMatcher(pattern, { ...opts, __engine: "nfa" });
    const named = compileMatcher(
      Array.isArray(pattern) ? pattern.map(naming) : naming(pattern),
      opts,
    );

    const matched = paths.map((p) => def.match(p));
    if (!ci) assertPrefixesCover(def, paths, matched);

    for (let i = 0; i < paths.length; i++) {
      const dir = paths[i];
      const ctx = `pattern=${JSON.stringify(pattern)} dir=${JSON.stringify(dir)} dot=${dot} ci=${ci}`;

      assert.equal(nfa.match(dir), matched[i], `is_match disagreement: ${ctx}`);

      const dm = def.matchDir(dir);

      const want = matched[i] || named.match(`${dir}/`);
      assert.equal(dm.matches(), want, `match flag != the directory rule: ${ctx} dm=${dm.kind}`);
      assert.equal(nfa.matchDir(dir).kind, dm.kind, `chains != NFA: ${ctx}`);

      const anyBelow = below[i].some((j) => matched[j]);
      if (anyBelow) {
        assert.ok(dm.mayMatchBelow(), `walker would lose a match: ${ctx} dm=${dm.kind}`);
      }

      assert.equal(
        dm.matchesAllBelow(),
        allBelow(def, dir, set),
        `all-below flag != every descendant matches: ${ctx} dm=${dm.kind}`,
      );
      cases++;
    }
  }
  return cases;
}

let total = 0;
total += check(patterns, universe, false, false);
total += check(patterns, universe, true, false);

const UNION_PATTERNS = ["a/b", "a/*", "*/b", "**/b", "a/**", "{a,b}/c", ".a/*", "?"];
const UNION_CORE = ["a/*", "**/b", ".a/*", "?"];
const unionSets = [];
for (const a of UNION_PATTERNS) for (const b of UNION_PATTERNS) unionSets.push([a, b]);
for (const a of UNION_CORE)
  for (const b of UNION_CORE) for (const c of UNION_CORE) unionSets.push([a, b, c]);
total += check(unionSets, universe, false, false);
total += check(unionSets, universe, true, false);

{
  const NAMING = ["a", "*", "**", "", "{a,}", "{*,a}", "{,*}", "a*"];
  const pats = [...enumerate(NAMING, 2), ...enumerate(NAMING, 3)];
  total += check(pats, universe, false, false);
  total += check(pats, universe, true, false);
}

{
  const SEG = ["a", "b", ".a"];
  const pats = ["", "a/", "*/"].flatMap((h) =>
    enumerate(["*", "a", "?", ".a"], 3).map((t) => `${h}**/${t}`),
  );
  const paths = [1, 2, 3, 4].flatMap((d) => enumerate(SEG, d));
  const below = [1, 2, 3].flatMap((d) => enumerate(SEG, d));
  total += check(pats, paths, false, false, below);
  total += check(pats, paths, true, false, below);
}

const CI_SEGMENTS = ["A", "b", "A*", "*A", "[A-B]", "{A,b}"];
const CI_PSEG = ["a", "A", "b", "ab"];
const ciPatterns = [...enumerate(CI_SEGMENTS, 1), ...enumerate(CI_SEGMENTS, 2)];
const ciUniverse = [...enumerate(CI_PSEG, 1), ...enumerate(CI_PSEG, 2)];
total += check(ciPatterns, ciUniverse, true, false);
total += check(ciPatterns, ciUniverse, true, true);

console.log(`✓ matchDir properties hold on ${total} exhaustive pattern×dir cases`);
