import assert from "node:assert/strict";
import { compileMatcher, DirMatch, GlobError } from "../src/index.js";

{
  const m = compileMatcher("!**/*.test.ts");
  for (const [d, matches] of [
    ["lib", true],
    ["src/a.test.ts", false],
  ]) {
    assert.equal(DirMatch.matches(m.matchDir(d)), matches, d);
    assert.equal(DirMatch.matches(m.matchDir(d)), m.match(d), d);
  }
  assert.ok(DirMatch.mayMatchBelow(m.matchDir("lib")));
  assert.ok(!DirMatch.matchesAllBelow(m.matchDir("lib")));
}

for (const v of [0, 1, 2, 3, 4, 5]) {
  assert.equal(
    DirMatch.from(DirMatch.matches(v), DirMatch.mayMatchBelow(v), DirMatch.matchesAllBelow(v)),
    v,
  );
  assert.ok(!DirMatch.matchesAllBelow(v) || DirMatch.mayMatchBelow(v));
}
assert.equal(DirMatch.from(false, false, true), DirMatch.DescendAll);

for (const [patterns, kind, index] of [
  [["src/**", "!**/*.test.ts"], "NegatedInUnion", 1],
  [["!a"], "NegatedInUnion", 0],
  [["a", "a", "!!b", "!c"], "NegatedInUnion", 3],
  [["!a", "[b"], "NegatedInUnion", 0],
  [["[b", "!a"], "UnterminatedClass", 0],
]) {
  assert.throws(
    () => compileMatcher(patterns),
    (e) => e instanceof GlobError && e.kind === kind && e.index === index,
    JSON.stringify(patterns),
  );
}
assert.throws(() => compileMatcher(["a", "!b"]), { pattern: "!b" });

console.log("✓ a negated pattern, the DirMatch helpers, a list with a negated member");

{
  const m = compileMatcher(Array.from({ length: 60 }, (_, i) => `k${i}{/,*x/y}`));
  assert.equal(m.matchDir("k5"), DirMatch.Pruned);
  assert.equal(m.matchDir("k5ax"), DirMatch.Descend);
}

console.log("✓ a sparse union prunes a folder whose slash alone matches");

if (process.platform === "win32") {
  const text = (m) => m.staticPrefixes().map((b) => new TextDecoder().decode(b));
  assert.deepEqual(text(compileMatcher(["src\\\\sub/*.ts", "src/sub/*.ts"])), ["src/sub"]);
  assert.deepEqual(text(compileMatcher("src\\\\sub/*.ts")), []);
  assert.deepEqual(text(compileMatcher("a\\\\b")), []);
  assert.equal(compileMatcher("a/b\\\\c/*.ts").matchDir("a"), DirMatch.Pruned);
  assert.equal(compileMatcher("src/**/*.ts").matchDir("src\\a"), DirMatch.Descend);
  assert.equal(compileMatcher("a/b").matchDir("a\\b"), DirMatch.Match);
  assert.equal(compileMatcher("a/**", { dot: false }).matchDir("a\\"), DirMatch.DescendAndMatch);
  console.log("✓ an escaped backslash is dead on Windows, and a folder's path may hold `\\`");
}
