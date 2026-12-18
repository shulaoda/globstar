import { compileMatcher } from "../src/glob.js";

{
  const buffer = globalThis.Buffer;
  globalThis.Buffer = undefined;
  try {
    const long = `é/${"a".repeat(4093)}`;
    if (compileMatcher("é/*").match(`${long}/b`) || !compileMatcher("é/*").match(long)) {
      throw new Error("a long path reads wrong without Buffer");
    }
  } finally {
    globalThis.Buffer = buffer;
  }
}

const COUNT = Number(process.argv[2] ?? 200000);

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

const rand = rng(0xc0ffee);
const pick = (arr) => arr[(rand() * arr.length) | 0];

const PAT_TOKENS = [
  "a",
  "b",
  "cc",
  ".",
  "..",
  "/",
  "*",
  "?",
  "**/",
  "/**",
  "**",
  "{a,b}",
  "{a,}",
  "*.ts",
  "[a-c]",
  "[!a]",
  "[^b]",
  "é",
  "中",
  "{*.ts,*.tsx}",
  "n*d",
  "e?t",
  "\\*",
  "\\?",
  "x",
  ".hidden",
  "{src,lib}/",
  "?*",
];
const PATH_TOKENS = [
  "a",
  "b",
  "cc",
  ".",
  "..",
  "/",
  "x",
  "é",
  "中",
  "🙂",
  "src",
  "lib",
  ".hidden",
  "a.ts",
  "b.tsx",
  "e.t",
  "ndt",
  "née",
  "caf",
  "é",
];

function genPattern() {
  const n = 1 + ((rand() * 5) | 0);
  let s = "";
  for (let i = 0; i < n; i++) s += pick(PAT_TOKENS);
  return s;
}
function genPath() {
  const n = (rand() * 6) | 0;
  let s = "";
  for (let i = 0; i < n; i++) s += pick(PATH_TOKENS);
  return s;
}

let tried = 0;
let bad = 0;
function check(pat, dot, ci, paths) {
  const seg = compileMatcher(pat, { dot, caseInsensitive: ci });
  const ref = compileMatcher(pat, { dot, caseInsensitive: ci, __engine: "bytes" });
  for (const path of paths) {
    tried++;
    const viaSeg = seg.match(path);
    const viaRef = ref.match(path);
    if (viaSeg !== viaRef) {
      bad++;
      console.error(
        `MATCH DIVERGENCE pat=${JSON.stringify(pat)} path=${JSON.stringify(path)} dot=${dot} ci=${ci} str=${viaSeg} bytes=${viaRef}`,
      );
    }
    const dirSeg = seg.matchDir(path);
    const dirRef = ref.matchDir(path);
    if (dirSeg.kind !== dirRef.kind) {
      bad++;
      console.error(
        `DIR DIVERGENCE pat=${JSON.stringify(pat)} dir=${JSON.stringify(path)} dot=${dot} ci=${ci} str=${dirSeg.kind} bytes=${dirRef.kind}`,
      );
    }
  }
}

for (let i = 0; i < COUNT && bad <= 20; i++) {
  check(genPattern(), rand() < 0.5, rand() < 0.25, [genPath()]);
}
// A glued segment past ASCII is read by its own code, which short random
// patterns do not build.
const pairs = PATH_TOKENS.flatMap((a) => PATH_TOKENS.map((b) => a + b));
for (const dot of [false, true]) check("{/,a,}".repeat(40) + "?", dot, false, pairs);

if (bad > 0) {
  console.error(`✗ ${bad} divergences over ${tried} cases`);
  process.exit(1);
}
console.log(`✓ string mode ≡ byte mode on ${tried} cases`);
