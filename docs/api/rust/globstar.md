# globstar

The matcher. It compares paths as bytes and never touches the disk. It has no dependencies and no `unsafe` code.

```sh
cargo add globstar
```

```rust
use globstar::{
    CompileOptions, DirMatch, Glob, GlobError, Matcher,
    Split, escape, split_prefix,
};
```

## `Glob`

A compiled pattern, or a list of patterns.

```rust
impl Glob {
    pub fn new(pattern: &str) -> Result<Glob, GlobError>;
    pub fn new_with(
        pattern: &str,
        opts: CompileOptions,
    ) -> Result<Glob, GlobError>;

    pub fn union<I, S>(patterns: I) -> Result<Glob, GlobError>
    where
        I: IntoIterator<Item = S>,
        S: AsRef<str>;
    pub fn union_with<I, S>(
        patterns: I,
        opts: CompileOptions,
    ) -> Result<Glob, GlobError>
    where
        I: IntoIterator<Item = S>,
        S: AsRef<str>;

    pub fn is_match(&self, path: &[u8]) -> bool;
    pub fn match_dir(&self, dir_path: &[u8]) -> DirMatch;
    pub fn static_prefixes(&self) -> Vec<Vec<u8>>;
}
```

| Method                | What it does                                                                                                                                                  |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `new`, `new_with`     | Compile one pattern.                                                                                                                                          |
| `union`, `union_with` | Compile a list: a path matches when any pattern does. See [Several patterns](../../guide/multi-pattern.md).                                                   |
| `is_match`            | Whether the whole path matches.                                                                                                                               |
| `match_dir`           | What the patterns mean for a folder, as a [`DirMatch`](#dirmatch). The path has no trailing `/`. See [Directory matching](../../guide/directory-matching.md). |
| `static_prefixes`     | The fixed start of each pattern, where a walk can begin. An empty one is the top folder.                                                                      |

- Paths are bytes, so names that are not valid UTF-8 work. From a `Path`, use `path.as_os_str().as_encoded_bytes()`.
- `Glob` is `Debug`, `Clone`, `Send` and `Sync`: compile once and share it between threads.
- `union` returns `NegatedInUnion` for a negated pattern, `EmptyPatternSet` for an empty list, and `InMember` when one pattern does not compile. A pattern given twice counts once.

```rust
let glob = Glob::new("src/**/*.ts")?;
assert!(glob.is_match(b"src/a.ts"));

let set = Glob::union(["src/**/*.ts", "docs/**/*.md"])?;
assert!(set.is_match(b"docs/guide/intro.md"));
assert!(set.match_dir(b"src").may_match_below());
assert_eq!(set.static_prefixes(), [b"docs".to_vec(), b"src".to_vec()]);
```

## `CompileOptions`

```rust
#[non_exhaustive]
pub struct CompileOptions {
    pub dot: bool,
    pub case_insensitive: bool,
}

impl CompileOptions {
    pub fn dot(self, v: bool) -> Self;
    pub fn case_insensitive(self, v: bool) -> Self;
}
```

| Field              | Default | What it does                                                                       |
| ------------------ | ------- | ---------------------------------------------------------------------------------- |
| `dot`              | `true`  | When `false`, `*`, `?`, `[!…]` and `**` do not match a `.` at the start of a name. |
| `case_insensitive` | `false` | When `true`, the ASCII letters match in either case. Other bytes must be the same. |

The struct is `#[non_exhaustive]`, so build it from `CompileOptions::default()` with the two setters. See [Matching paths](../../guide/matching.md#options).

```rust
let opts = CompileOptions::default().dot(false).case_insensitive(true);
let glob = Glob::new_with("*.MD", opts)?;
assert!(glob.is_match(b"readme.md"));
assert!(!glob.is_match(b".notes.md"));
```

## `escape()`

Returns the pattern that matches `text` and nothing else. Use it to put a name or a folder you did not write into a pattern.

```rust
pub fn escape(text: &str) -> Cow<'_, str>;
```

- A `\` goes before each of `* ? [ ] { } , \`, and before a `!` at the start.
- On Windows, where `\` is a separator in a path, each `\` becomes `/`, so a native path goes in as it is.
- When nothing needs a change, it returns `text` itself, without a copy.

```rust
assert_eq!(escape("my[app]"), r"my\[app\]");
let glob = Glob::new(&format!("{}/**", escape("my[app]")))?;
assert!(glob.is_match(b"my[app]/src/a.ts"));
```

See [Escaping a whole string](../../guide/building-patterns.md#escape).

## `split_prefix()`

Cuts a pattern where its first part with a wildcard, a class or a brace starts.

```rust
pub fn split_prefix(pattern: &str) -> Result<Split<'_>, GlobError>;

pub struct Split<'a> {
    /// true for a negated pattern, like `!src/*`
    pub negated: bool,
    /// the plain path before the cut, with the escapes taken out
    pub prefix: Cow<'a, str>,
    /// the pattern from the cut on
    pub rest: Cow<'a, str>,
}
```

- The parts give the pattern back: `!` when `negated`, then `escape(&prefix)`, then `rest`, matches what `pattern` does.
- Braces are not expanded, so `{src,lib}/*.rs` has an empty `prefix`.
- Both strings borrow from `pattern`, unless an escape was taken out or a `\` put in.
- A pattern that does not compile returns its [`GlobError`](#globerror).

```rust
let split = split_prefix("../shared/src/**/*.ts")?;
assert!(!split.negated);
assert_eq!(split.prefix, "../shared/src/");
assert_eq!(split.rest, "**/*.ts");
```

See [Moving a pattern to another folder](../../guide/building-patterns.md#split).

## `DirMatch`

The answer `match_dir` gives: three facts about a folder in one enum.

```rust
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DirMatch {
    Match,
    Pruned,
    Descend,
    DescendAndMatch,
    DescendAll,
    DescendAllAndMatch,
}

impl DirMatch {
    pub fn matches(self) -> bool;
    pub fn may_match_below(self) -> bool;
    pub fn matches_all_below(self) -> bool;
    pub fn new(matches: bool, may_below: bool, all_below: bool) -> Self;
}
```

| Value                | `matches` | `may_match_below` | `matches_all_below` |
| -------------------- | :-------: | :---------------: | :-----------------: |
| `Match`              |     ✓     |         ✗         |          ✗          |
| `Pruned`             |     ✗     |         ✗         |          ✗          |
| `Descend`            |     ✗     |         ✓         |          ✗          |
| `DescendAndMatch`    |     ✓     |         ✓         |          ✗          |
| `DescendAll`         |     ✗     |         ✓         |          ✓          |
| `DescendAllAndMatch` |     ✓     |         ✓         |          ✓          |

| Method                               | What it says                                                                        |
| ------------------------------------ | ----------------------------------------------------------------------------------- |
| `matches()`                          | The folder's own path matches.                                                      |
| `may_match_below()`                  | Something inside may match. `false` is certain.                                     |
| `matches_all_below()`                | Everything inside matches. `true` is certain. With `dot: false` it is never `true`. |
| `new(matches, may_below, all_below)` | The value with these three facts.                                                   |

Read the facts, not the names: a pattern that picks files and a pattern that leaves files out read them differently.

```rust
let exclude = Glob::union(["**/node_modules/**", "**/*.log"])?;
// Everything inside is left out: skip the folder.
assert!(exclude.match_dir(b"node_modules").matches_all_below());
// The folder's name ends in .log, but its files need not.
assert!(!exclude.match_dir(b"app.log").matches_all_below());
```

## `Matcher`

The three questions of `Glob` as a trait.

```rust
pub trait Matcher {
    fn is_match(&self, path: &[u8]) -> bool;
    fn match_dir(&self, dir_path: &[u8]) -> DirMatch;
    fn static_prefixes(&self) -> Vec<Vec<u8>>;
}
```

`Glob` implements it. The trait is object safe, so you can hold a `Box<dyn Matcher>` when matchers come from more than one source.

## `GlobError`

The reason a pattern does not compile.

```rust
#[non_exhaustive]
pub enum GlobError {
    Empty,
    TooLong { len: usize, max: usize },
    UnterminatedClass { at: usize },
    UnterminatedBrace { at: usize },
    TrailingBackslash,
    EscapedSeparator { at: usize },
    BraceNestingTooDeep { max: usize },
    InvalidRange { at: usize, low: char, high: char },
    EmptyPatternSet,
    NegatedInUnion { index: usize, pattern: String },
    InMember { index: usize, error: Box<GlobError> },
}

impl GlobError {
    pub fn root(&self) -> &GlobError;
}

// in globstar::error
pub const MAX_PATTERN_LEN: usize = 65536;
pub const MAX_BRACE_NESTING: usize = 32;
```

- `at` counts bytes. `index` counts the patterns of a list from 0.
- It implements `Display` and `std::error::Error`. For `InMember`, `source()` is the error inside, and `root()` reads through to it.
- The enum is `#[non_exhaustive]`, so a `match` needs a `_` arm.

```rust
match Glob::new("src/[a") {
    Ok(glob) => println!("{}", glob.is_match(b"src/a.ts")),
    Err(GlobError::UnterminatedClass { at }) => {
        eprintln!("the `[` at byte {at} never closes")
    }
    Err(err) => eprintln!("{err}"),
}
```

[Errors and limits](../../guide/errors.md) explains each kind with an example.
