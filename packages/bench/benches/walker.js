import { bench, run, group, summary, do_not_optimize } from "mitata";
import fastGlob from "fast-glob";
import { globby } from "globby";
import { glob as tinyGlob } from "tinyglobby";
import { glob } from "@globstar/walk";
import { compileMatcher } from "@globstar/core";

import { mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TREES = [
  {
    name: "small",
    areas: 1,
    modules: 5,
    subs: 1,
    tests: 5,
    pkgs: 5,
    filesPerPkg: 5,
    distChunks: 10,
  },
  {
    name: "large",
    areas: 5,
    modules: 50,
    subs: 10,
    tests: 200,
    pkgs: 200,
    filesPerPkg: 30,
    distChunks: 500,
  },
];
const AREAS = ["cli", "server", "client", "core", "shared"];

// The tree's files, made again unless `.built` lists them and they are all
// there (the OS may clean a temp folder), three of them under dot folders so
// that a walker's `dot` shows.
function buildTree(shape) {
  const paths = [];
  for (let a = 0; a < shape.areas; a++) {
    const area = AREAS[a % AREAS.length];
    for (let m = 0; m < shape.modules; m++) {
      for (const ext of ["ts", "rs", "js", "md"]) {
        paths.push(`src/${area}/module_${m}.${ext}`);
        for (let s = 0; s < shape.subs; s++) {
          paths.push(`src/${area}/sub${s}/file_${m}.${ext}`);
        }
      }
    }
  }
  for (let i = 0; i < shape.tests; i++) {
    paths.push(`tests/unit/test_${i}.ts`);
    paths.push(`tests/integration/test_${i}.ts`);
  }
  for (let pkg = 0; pkg < shape.pkgs; pkg++) {
    for (let f = 0; f < shape.filesPerPkg; f++) {
      paths.push(`node_modules/pkg${pkg}/src/file${f}.ts`);
      paths.push(`node_modules/pkg${pkg}/dist/bundle${f}.js`);
    }
  }
  for (let i = 0; i < shape.distChunks; i++) {
    paths.push(`dist/chunk_${i}.js`);
    paths.push(`dist/chunk_${i}.js.map`);
  }
  paths.push(".cache/build.js", ".cache/notes.md", "src/.local/state.ts");

  const root = join(tmpdir(), `glob-bench-tree-multi-js-${shape.name}`);
  const sentinel = join(root, ".built");
  const listed = paths.join("\n");
  const whole =
    existsSync(sentinel) &&
    readFileSync(sentinel, "utf8") === listed &&
    paths.every((p) => existsSync(join(root, p)));
  if (!whole) {
    rmSync(root, { recursive: true, force: true });
    for (const rel of paths) {
      const p = join(root, rel);
      mkdirSync(join(p, ".."), { recursive: true });
      writeFileSync(p, "");
    }
    writeFileSync(sentinel, listed);
  }
  return { root, paths };
}

const PATTERNS_SMALL = ["**/*.ts", "**/*.tsx", "**/*.js", "**/*.jsx"];
const PATTERNS_HUGE = [
  "src/**/*.ts",
  "src/**/*.tsx",
  "tests/**/*.test.ts",
  "**/*.json",
  "**/package.json",
  "components/**/*.vue",
  "scripts/**/*.sh",
  "docs/**/*.md",
  "src/**/*.spec.ts",
  "**/*.md",
];
// The two sets above leave no folder to skip; these do.
const SETS = {
  "multi-small": [PATTERNS_SMALL, []],
  "multi-huge": [PATTERNS_HUGE, []],
  rooted: [["src/**/*.ts", "tests/**/*.ts"], []],
  ignore: [
    ["**/*.ts", "**/*.js"],
    ["**/node_modules/**", "dist/**"],
  ],
};

// The A/B driver passes `--only=<regex>`: only the groups it matches run.
const ONLY = new RegExp(process.argv.find((a) => a.startsWith("--only="))?.slice(7) ?? "");

// Each walker must find the files globstar's matcher picks from the tree's
// own list before it is timed, or the bench stops.
for (const shape of TREES) {
  const { root, paths } = buildTree(shape);
  for (const [label, [patterns, ignore]] of Object.entries(SETS)) {
    const name = `walk_${shape.name}_${label}`;
    if (!ONLY.test(name)) continue;
    const matcher = compileMatcher(patterns);
    const skip = ignore.map((p) => compileMatcher(p));
    const want = paths
      .filter((p) => matcher.match(p) && !skip.some((m) => m.match(p)))
      .sort()
      .join("\n");
    const opts = { cwd: root, dot: true, onlyFiles: true, ignore };
    const walkers = {
      globstar: () => glob(patterns, { cwd: root, dot: true, ignore }),
      "fast-glob": () => fastGlob(patterns, opts),
      globby: () => globby(patterns, opts),
      tinyglobby: () => tinyGlob(patterns, opts),
    };
    for (const [walker, walk] of Object.entries(walkers)) {
      if ((await walk()).sort().join("\n") !== want) {
        throw new Error(`${walker} finds other files on the ${shape.name} tree, ${label}`);
      }
    }
    group(name, () => {
      summary(() => {
        for (const [walker, walk] of Object.entries(walkers)) {
          bench(walker, async () => do_not_optimize(await walk()));
        }
      });
    });
  }
}

await run({ format: "mitata" });
