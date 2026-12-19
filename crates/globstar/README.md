# globstar

Glob matching for paths: compile a pattern once, then match paths as
bytes. The npm package [`@globstar/core`] implements the same spec and
gives the same answer for every pattern and path.

```rust
use globstar::Glob;

let glob = Glob::new("src/**/*.rs").unwrap();
assert!(glob.is_match(b"src/engine/mod.rs"));
assert!(!glob.is_match(b"README.md"));
```

A pattern can use `*`, `?`, `**`, classes such as `[a-z]` and `[!a-z]`,
braces such as `{a,b}`, `\` escapes, and a leading `!` that negates it.
Patterns are `&str`. Paths are `&[u8]`, so a file name that is not UTF-8
can match too. A `?` or a class matches one character: a UTF-8 code
point, or a single byte that is not valid UTF-8.

Two calls are for walkers. `static_prefixes` gives the folders a walk can
start in. `match_dir` tells whether a folder matches, whether a path below
it can match, and whether every path below it matches. A walker that picks
files goes into a folder only when a path below it can match. A walker
that ignores files skips a whole folder only when every path below it
matches.

```rust
use globstar::Glob;

let glob = Glob::new("src/**/*.rs").unwrap();
assert!(glob.match_dir(b"src/engine").may_match_below());
assert!(!glob.match_dir(b"target").may_match_below());

let ignore = Glob::union(["**/node_modules/**", "**/*.log"]).unwrap();
assert!(ignore.match_dir(b"node_modules").matches_all_below());
assert!(!ignore.match_dir(b"src").matches_all_below());
```

The [`globstar-walk`] crate walks the file system with these patterns.
The spec and the test corpus shared by both packages are in the
[repository](https://github.com/shulaoda/globstar).

## Stability

The supported API is the items at the crate root and the `error` module.
The `#[doc(hidden)]` modules and the `internals` feature are for the
repository's tests and tools, and can change in any release.

[`@globstar/core`]: https://www.npmjs.com/package/@globstar/core
[`globstar-walk`]: https://crates.io/crates/globstar-walk
