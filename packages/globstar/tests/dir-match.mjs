import assert from "node:assert/strict";
import { compileMatcher, DirMatch, GlobError } from "../src/index.js";

{
  const m = compileMatcher("!**/*.test.ts");
  for (const [d, matches] of [
    ["lib", true],
    ["src/a.test.ts", false],
  ]) {
    assert.equal(m.matchDir(d).matches(), matches, d);
  }
  assert.ok(m.matchDir("lib").mayMatchBelow());
  assert.ok(!m.matchDir("lib").matchesAllBelow());
}

for (const [pattern, dir, kind, facts] of [
  ["src/**/*.ts", "lib", "Pruned", [false, false, false]],
  ["src", "src", "Match", [true, false, false]],
  ["src/**/*.ts", "src", "Descend", [false, true, false]],
  ["src{,/**/*.ts}", "src", "DescendAndMatch", [true, true, false]],
  ["dist/**/*", "dist", "DescendAll", [false, true, true]],
  ["**", "a", "DescendAllAndMatch", [true, true, true]],
]) {
  const d = compileMatcher(pattern).matchDir(dir);
  assert.ok(d instanceof DirMatch && Object.isFrozen(d), pattern);
  assert.equal(d.kind, kind, pattern);
  assert.deepEqual([d.matches(), d.mayMatchBelow(), d.matchesAllBelow()], facts, pattern);
}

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

console.log("✓ a negated pattern, the six DirMatch kinds, a list with a negated member");

{
  const m = compileMatcher(Array.from({ length: 60 }, (_, i) => `k${i}{/,*x/y}`));
  assert.equal(m.matchDir("k5").kind, "Match");
  assert.equal(m.matchDir("k5ax").kind, "Descend");
  const cut = compileMatcher(`k/${"{/,a,}".repeat(40)}{,/}`);
  assert.equal(cut.matchDir("k").kind, "DescendAndMatch");
}

console.log("✓ the sparse NFA matches a folder named through a join");

{
  for (const d of ["src", "src/", "src//"]) {
    assert.equal(compileMatcher("src/*").matchDir(d).kind, "Descend", d);
    assert.equal(compileMatcher("src/**").matchDir(d).kind, "DescendAllAndMatch", d);
    assert.equal(compileMatcher("src/").matchDir(d).kind, "Match", d);
  }
  assert.equal(compileMatcher("/").matchDir("//").kind, "Match");
  assert.equal(compileMatcher("/p/**").matchDir("/").kind, "Pruned");
  assert.equal(compileMatcher("src/").matchDir("").kind, "Descend");
  assert.ok(!compileMatcher("src/**").match("src"));
}

console.log("✓ a folder's trailing separators are dropped, and src/** matches the folder src");

for (const size of [1, 6, 400]) {
  const heads = ["a", "ab", "a.b", "é"];
  const members = Array.from({ length: size }, (_, i) => `${heads[i % 4]}/${i % 7}/x${i}`);
  for (const caseInsensitive of [false, true]) {
    const fold = (s) => (caseInsensitive ? s.toLowerCase() : s);
    const m = compileMatcher(members, { caseInsensitive });
    for (const d of ["a", "A", "ab", "a.b", "é", "É", "a/4", "a/4/x4", "a/1", "b", "a.", "x"]) {
      const below = members.some((p) => fold(p).startsWith(fold(d) + "/"));
      assert.equal(m.matchDir(d).mayMatchBelow(), below, `${size} ${caseInsensitive} ${d}`);
    }
  }
}

console.log("✓ a list of literals may match below a folder exactly when a member starts with it");

if (process.platform === "win32") {
  assert.deepEqual(compileMatcher(["src\\\\sub/*.ts", "src/sub/*.ts"]).staticPrefixes(), [
    "src/sub",
  ]);
  assert.deepEqual(compileMatcher("src\\\\sub/*.ts").staticPrefixes(), []);
  assert.deepEqual(compileMatcher("a\\\\b").staticPrefixes(), []);
  assert.equal(compileMatcher("a/b\\\\c/*.ts").matchDir("a").kind, "Pruned");
  assert.equal(compileMatcher("src/**/*.ts").matchDir("src\\a").kind, "Descend");
  assert.equal(compileMatcher("a/b").matchDir("a\\b").kind, "Match");
  assert.equal(compileMatcher("a/**", { dot: false }).matchDir("a\\").kind, "DescendAndMatch");
  assert.equal(compileMatcher("src/*").matchDir("src/\\").kind, "Descend");
  console.log("✓ an escaped backslash is dead on Windows, and a folder's path may hold `\\`");
}
