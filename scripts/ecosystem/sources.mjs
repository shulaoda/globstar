// The test suites the ecosystem corpus is harvested from. Each is pinned to
// the version of its library that the workspace runs (`packages/bench` for
// JS, `Cargo.lock` for Rust), and the generator checks that they agree.

import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

export const SOURCES = [
  {
    id: "picomatch",
    side: "js",
    version: "4.0.7",
    tarball: "https://codeload.github.com/micromatch/picomatch/tar.gz/refs/tags/4.0.7",
    tree: "https://github.com/micromatch/picomatch/tree/4.0.7/test",
    note: "what tinyglobby matches with",
  },
  {
    id: "micromatch",
    side: "js",
    version: "4.0.8",
    tarball: "https://codeload.github.com/micromatch/micromatch/tar.gz/refs/tags/4.0.8",
    tree: "https://github.com/micromatch/micromatch/tree/4.0.8/test",
    note: "picomatch 2 inside; what fast-glob (npm) and globby match with",
  },
  {
    id: "minimatch",
    side: "js",
    version: "11.0.21",
    tarball: "https://codeload.github.com/isaacs/minimatch/tar.gz/refs/tags/v11.0.21",
    tree: "https://github.com/isaacs/minimatch/tree/v11.0.21/test",
    note: "the Bash 1.14.7 glob-test list and its additions",
  },
  {
    id: "globset",
    side: "rust",
    version: "0.4.22",
    tarball: "https://static.crates.io/crates/globset/globset-0.4.22.crate",
    tree: "https://github.com/BurntSushi/ripgrep/blob/master/crates/globset/src/glob.rs",
    note: "",
  },
  {
    id: "fast-glob",
    side: "rust",
    version: "1.1.2",
    tarball: "https://codeload.github.com/oxc-project/fast-glob/tar.gz/refs/tags/v1.1.2",
    tree: "https://github.com/oxc-project/fast-glob/blob/v1.1.2/tests/test.rs",
    note: "",
  },
  {
    id: "wax",
    side: "rust",
    version: "0.7.0",
    tarball: "https://codeload.github.com/olson-sean-k/wax/tar.gz/refs/tags/v0.7.0",
    tree: "https://github.com/olson-sean-k/wax/blob/v0.7.0/src/lib.rs",
    note: "",
  },
];

// Downloads a suite once into `cacheDir/<id>-<version>`, and deletes the
// folders of its other versions.
export async function fetchSource(source, cacheDir) {
  const name = `${source.id}-${source.version}`;
  const dir = join(cacheDir, name);
  mkdirSync(cacheDir, { recursive: true });
  for (const entry of readdirSync(cacheDir)) {
    if (entry.startsWith(`${source.id}-`) && entry !== name)
      rmSync(join(cacheDir, entry), { recursive: true, force: true });
  }
  if (existsSync(join(dir, ".complete"))) return dir;
  mkdirSync(dir, { recursive: true });
  const res = await fetch(source.tarball);
  if (!res.ok) throw new Error(`${source.tarball}: HTTP ${res.status}`);
  const input = Buffer.from(await res.arrayBuffer());
  execFileSync("tar", ["xzf", "-", "-C", dir, "--strip-components=1"], { input });
  writeFileSync(join(dir, ".complete"), "");
  return dir;
}
