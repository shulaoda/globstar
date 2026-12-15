# Rust API

Two crates, both free of `unsafe` code. `globstar` has no dependencies, and `globstar-walk` depends on `globstar` alone:

- [`globstar`](#globstar): the matcher. It compares paths as bytes and never touches the disk.
- [`globstar-walk`](#globstar-walk): the walker. It finds files on disk with the matcher.

## `globstar` {#globstar}

```rust
use globstar::{CompileOptions, DirMatch, Glob, GlobError, Matcher, Split, escape, split_prefix};
```

### `Glob`

A compiled pattern, or list of patterns.

```rust
impl Glob {
    pub fn new(pattern: &str) -> Result<Glob, GlobError>;
    pub fn new_with(pattern: &str, opts: CompileOptions) -> Result<Glob, GlobError>;
    pub fn union<I, S>(patterns: I) -> Result<Glob, GlobError>
    where I: IntoIterator<Item = S>, S: AsRef<str>;
    pub fn union_with<I, S>(patterns: I, opts: CompileOptions) -> Result<Glob, GlobError>
    where I: IntoIterator<Item = S>, S: AsRef<str>;

    pub fn is_match(&self, path: &[u8]) -> bool;
    pub fn match_dir(&self, dir_path: &[u8]) -> DirMatch;
    pub fn static_prefixes(&self) -> Vec<Vec<u8>>;
}
```

| Method                | What it does                                                                                             |
| --------------------- | -------------------------------------------------------------------------------------------------------- |
| `new`, `new_with`     | Compile one pattern.                                                                                     |
| `union`, `union_with` | Compile a list: a path matches when any pattern does. See [Several patterns](../guide/multi-pattern.md). |
| `is_match`            | Whether the whole path matches.                                                                          |
| `match_dir`           | What the patterns mean for a folder. See [Directory matching](../guide/directory-matching.md).           |
| `static_prefixes`     | The fixed start of each pattern, where a walk can begin. An empty one means the top folder.              |

```rust
let glob = Glob::new("src/**/*.ts")?;
assert!(glob.is_match(b"src/a.ts"));

let set = Glob::union(["src/**/*.ts", "docs/**/*.md"])?;
assert!(set.is_match(b"docs/guide/intro.md"));
assert_eq!(set.static_prefixes(), vec![b"docs".to_vec(), b"src".to_vec()]);
```

- Paths are bytes, so names that are not valid UTF-8 work. From a `Path`, use `path.as_os_str().as_encoded_bytes()`.
- `Glob` is `Debug`, `Clone`, `Send` and `Sync`: compile once and share it between threads.
- `union` returns `NegatedInUnion` for a negated pattern (an odd number of leading `!`), `EmptyPatternSet` for an empty list, and `InMember` when one pattern does not compile. A pattern given twice counts once.

### `CompileOptions`

```rust
let opts = CompileOptions::default().dot(false).case_insensitive(true);
let glob = Glob::new_with("*.MD", opts)?;
assert!(glob.is_match(b"readme.md"));
assert!(!glob.is_match(b".notes.md"));
```

| Option             | Default | What it does                                                                       |
| ------------------ | ------- | ---------------------------------------------------------------------------------- |
| `dot`              | `true`  | When `false`, `*`, `?`, `[!…]` and `**` do not match a `.` at the start of a name. |
| `case_insensitive` | `false` | When `true`, the ASCII letters match in either case. Other bytes must be the same. |

The struct is `#[non_exhaustive]`: build it from `default()` with the two setters. See [Matching paths](../guide/matching.md#options).

### `escape`

```rust
pub fn escape(text: &str) -> Cow<'_, str>;
```

Returns the pattern that matches `text` and nothing else: a `\` goes before each of `* ? [ ] { } , \` and before a `!` at the start. Use it to put a name or a folder you did not write into a pattern. When it changes nothing, it returns `text` itself, without a copy.

```rust
assert_eq!(escape("my[app]"), r"my\[app\]");
let glob = Glob::new(&format!("{}/**", escape("my[app]")))?;
assert!(glob.is_match(b"my[app]/src/a.ts"));
```

On Windows, where `\` is a separator in a path, each `\` becomes `/`, so a native path goes in as it is. See [Escaping a whole string](../guide/building-patterns.md#escape).

### `split_prefix`

```rust
pub fn split_prefix(pattern: &str) -> Result<Split<'_>, GlobError>;

pub struct Split<'a> {
    pub negated: bool,
    pub prefix: Cow<'a, str>,
    pub rest: Cow<'a, str>,
}
```

Cuts a pattern where its first part with a wildcard, a class or a brace starts. `prefix` is the plain path before that part, with the escapes taken out, and `rest` is the pattern from there on. A `!` at the start is read apart, into `negated`. Both strings borrow from `pattern` unless an escape was taken out or a `\` put in.

```rust
let split = split_prefix("../shared/src/**/*.ts")?;
assert!(!split.negated);
assert_eq!(split.prefix, "../shared/src/");
assert_eq!(split.rest, "**/*.ts");
```

The parts give the pattern back: `!` when `negated`, then `escape(&prefix)`, then `rest`, matches what `pattern` does. Braces are not expanded, so `{src,lib}/*.rs` has an empty `prefix`. A pattern that does not compile returns its `GlobError`. See [Moving a pattern to another folder](../guide/building-patterns.md#split).

### `DirMatch`

The answer `match_dir` gives: three facts about a folder in one enum.

```rust
pub enum DirMatch {
    Match,              // the folder matches; nothing inside can
    Pruned,             // neither the folder nor anything inside matches
    Descend,            // the folder does not match; something inside may
    DescendAndMatch,    // the folder matches, and something inside may
    DescendAll,         // the folder does not match; everything inside does
    DescendAllAndMatch, // the folder matches, and so does everything inside
}
```

| Method                       | What it says                                                                        |
| ---------------------------- | ----------------------------------------------------------------------------------- |
| `matches()`                  | The folder's own path matches.                                                      |
| `may_match_below()`          | Something inside may match. `false` is certain.                                     |
| `matches_all_below()`        | Everything inside matches. `true` is certain. With `dot: false` it is never `true`. |
| `DirMatch::new(m, may, all)` | The value with these three facts.                                                   |

Read the facts, not the names: a pattern that picks files and a pattern that leaves files out read them differently.

```rust
let exclude = Glob::union(["**/node_modules/**", "**/*.log"])?;
// Everything inside is left out: skip the folder.
assert!(exclude.match_dir(b"node_modules").matches_all_below());
// The folder's name ends in .log, but its files need not.
assert!(!exclude.match_dir(b"app.log").matches_all_below());
```

### `Matcher`

```rust
pub trait Matcher {
    fn is_match(&self, path: &[u8]) -> bool;
    fn match_dir(&self, dir_path: &[u8]) -> DirMatch;
    fn static_prefixes(&self) -> Vec<Vec<u8>>;
}
```

The three questions as a trait, implemented by `Glob`. It is object safe, so you can hold a `Box<dyn Matcher>` when matchers come from more than one source.

### `GlobError`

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
```

`at` counts bytes. `GlobError` implements `Display` and `std::error::Error`. For `InMember`, `source()` is the error inside, and `root()` reads through to it. The enum is `#[non_exhaustive]`, so a `match` needs a `_` arm. [Errors and limits](../guide/errors.md) explains each kind. The limits are `globstar::error::MAX_PATTERN_LEN` (65,536) and `MAX_BRACE_NESTING` (32).

```rust
match Glob::new("src/[a") {
    Ok(glob) => println!("{}", glob.is_match(b"src/a.ts")),
    Err(GlobError::UnterminatedClass { at }) => eprintln!("the `[` at byte {at} never closes"),
    Err(err) => eprintln!("{err}"),
}
```

## `globstar-walk` {#globstar-walk}

```rust
use globstar_walk::{DirEntry, Walk, WalkError, WalkOptions};
```

### `Walk`

An iterator over the files under a folder that the patterns match.

```rust
impl Walk {
    pub fn new(pattern: &str, opts: impl Into<WalkOptions>) -> Result<Walk, WalkError>;
    pub fn from_patterns<I, S>(patterns: I, opts: impl Into<WalkOptions>) -> Result<Walk, WalkError>
    where I: IntoIterator<Item = S>, S: AsRef<str>;
    pub fn cwd(&self) -> &Path;
}

impl Iterator for Walk {
    type Item = Result<DirEntry, WalkError>;
}
```

```rust
for entry in Walk::from_patterns(["src/**/*.ts", "!**/*.test.ts"], "app")? {
    println!("{}", entry?.relative());
}
```

- `opts` is a `WalkOptions`, or anything that turns into a folder path (`&str`, `String`, `&Path`, `PathBuf`), which walks that folder with the default options.
- A pattern that starts with `!` leaves entries out. A folder it matches is left out with everything inside it.
- Each item is a matching file, with an absolute path under `cwd()` and its path relative to `cwd()`. The order is not fixed, so sort the items if you need one.
- A read error is one `Err` item, and the walk goes on after it. A bad pattern is an error from `new` or `from_patterns`.

[Finding files](../guide/walking.md) explains all of this with examples.

### `WalkOptions`

```rust
let opts = WalkOptions { dot: true, ..WalkOptions::new("app") };
```

`WalkOptions::new(cwd)` gives the defaults with that folder, and `WalkOptions::default()` walks `.`.

| Field              | Type          | Default | What it does                                                                                                               |
| ------------------ | ------------- | ------- | -------------------------------------------------------------------------------------------------------------------------- |
| `cwd`              | `PathBuf`     | `.`     | The folder to walk. Patterns are relative to it.                                                                           |
| `dot`              | `bool`        | `false` | Lets wildcards match names that start with `.`.                                                                            |
| `case_insensitive` | `bool`        | `false` | Makes the ASCII letters match in either case.                                                                              |
| `follow_symlinks`  | `bool`        | `true`  | Follows symbolic links. `false` returns links as they are, unless a pattern names one.                                     |
| `ignore`           | `Vec<String>` | empty   | More patterns to leave out, the same as `!` patterns. A folder goes with everything in it. An entry cannot start with `!`. |

### `DirEntry`

| Method        | Returns                | What it gives                                                 |
| ------------- | ---------------------- | ------------------------------------------------------------- |
| `path()`      | `&Path`                | the absolute path                                             |
| `into_path()` | `PathBuf`              | the same, owned                                               |
| `relative()`  | `Cow<str>`             | the path below `cwd`, with `/` on every platform (`src/a.ts`) |
| `file_name()` | `&OsStr`               | the last part of the path                                     |
| `file_type()` | `FileType`             | its type: a link the walk followed has its target's type      |
| `depth()`     | `usize`                | how deep it is: the children of `cwd` are depth 1             |
| `metadata()`  | `io::Result<Metadata>` | its metadata, links not followed                              |

### `WalkError`

```rust
#[non_exhaustive]
pub enum WalkError {
    InvalidPattern {
        pattern: String,
        reason: String,
        source: Option<GlobError>,
    },
    Io { path: PathBuf, source: io::Error },
}
```

`InvalidPattern` names the pattern as you wrote it (one over the size limit is cut to its first 64 characters and `…`) and says what is wrong. `source` is `None` when the walker refuses the pattern itself. When the walker changed a pattern before reading it, such as `./src/[a`, `reason` ends with `(read as 'src/[a')`, and the `at` of the `GlobError` counts in that text. `Io` names the folder being read, or the path that failed. `WalkError` implements `Display` and `std::error::Error`, and `source()` gives the error behind it, when there is one.
