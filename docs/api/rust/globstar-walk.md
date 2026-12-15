# globstar-walk

The walker. It finds files on disk with the matcher from [`globstar`](./globstar.md), its only dependency. It has no `unsafe` code.

```rust
use globstar_walk::{DirEntry, Walk, WalkError, WalkOptions};
```

## `Walk`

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

[Finding files](../../guide/walking.md) explains all of this with examples.

## `WalkOptions`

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

## `DirEntry`

| Method        | Returns                | What it gives                                                 |
| ------------- | ---------------------- | ------------------------------------------------------------- |
| `path()`      | `&Path`                | the absolute path                                             |
| `into_path()` | `PathBuf`              | the same, owned                                               |
| `relative()`  | `Cow<str>`             | the path below `cwd`, with `/` on every platform (`src/a.ts`) |
| `file_name()` | `&OsStr`               | the last part of the path                                     |
| `file_type()` | `FileType`             | its type: a link the walk followed has its target's type      |
| `depth()`     | `usize`                | how deep it is: the children of `cwd` are depth 1             |
| `metadata()`  | `io::Result<Metadata>` | its metadata, links not followed                              |

## `WalkError`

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

`InvalidPattern` names the pattern as you wrote it (one over the size limit is cut to its first 64 characters and `…`) and says what is wrong. `source` is `None` when the walker refuses the pattern itself. When the walker changed a pattern before reading it, such as `./src/[a`, `reason` ends with `(read as 'src/[a')`, and the `at` of the [`GlobError`](./globstar.md#globerror) counts in that text. `Io` names the folder being read, or the path that failed. `WalkError` implements `Display` and `std::error::Error`, and `source()` gives the error behind it, when there is one.
