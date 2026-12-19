# @globstar/core

Glob matching for paths. It only compares strings, with no file system
access and no `node:` imports, so it runs in any JavaScript runtime. The
Rust crate [`globstar`] implements the same spec and gives the same answer
for every pattern and path.

```js
import { globstar } from "@globstar/core";

const isSource = globstar("src/**");
isSource("src/foo.ts"); // true
isSource("README.md"); // false
```

A pattern can use `*`, `?`, `**`, classes such as `[a-z]` and `[!a-z]`,
braces such as `{a,b}`, `\` escapes, and a leading `!` that negates it.

Two calls are for walkers. `staticPrefixes` gives the folders a walk can
start in. `matchDir` tells whether a folder matches, whether a path below
it can match, and whether every path below it matches. A walker that
ignores files skips a whole folder only in the last case:

```js
import { compileMatcher } from "@globstar/core";

const ignore = compileMatcher(["**/node_modules/**", "**/*.log"]);
ignore.matchDir("node_modules").matchesAllBelow(); // true
ignore.matchDir("src").matchesAllBelow(); // false
```

The [`@globstar/walk`] package walks the file system with these patterns.
The spec and the test corpus shared by both packages are in the
[repository](https://github.com/shulaoda/globstar).

[`globstar`]: https://crates.io/crates/globstar
[`@globstar/walk`]: https://www.npmjs.com/package/@globstar/walk
