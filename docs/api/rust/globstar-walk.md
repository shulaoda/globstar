# globstar-walk

The walker. It finds files on disk with the matcher from [`globstar`](./globstar.md), its only dependency. It has no `unsafe` code.

```sh
cargo add globstar-walk
```

```rust
use globstar_walk::{DirEntry, Walk, WalkError, WalkOptions};
```

## `Walk`

An iterator over the files under a folder that the patterns match.

```rust
impl Walk {
    pub fn new(
        pattern: &str,
        opts: impl Into<WalkOptions>,
    ) -> Result<Walk, WalkError>;
    pub fn from_patterns<I, S>(
        patterns: I,
        opts: impl Into<WalkOptions>,
    ) -> Result<Walk, WalkError>
    where
        I: IntoIterator<Item = S>,
        S: AsRef<str>;

    pub fn cwd(&self) -> &Path;
}

impl Iterator for Walk {
    type Item = Result<DirEntry, WalkError>;
}
```

- `opts` is a [`WalkOptions`](#walkoptions), or a folder path (`&str`, `String`, `&Path`, `PathBuf`) to walk with the default options.
- A pattern that starts with `!` leaves out the files it matches. A pattern that ends in `/` stands for every file in that folder, so `!dist/` is `!dist/**`.
- Each item is a matching file. The order is not fixed, so sort the items if you need one.
- A bad pattern is an error from `new` or `from_patterns`. A read error is one `Err` item, and the walk goes on after it.
- `cwd()` is the folder being walked, as an absolute path.

```rust
for entry in Walk::from_patterns(["src/**/*.ts", "!**/*.test.ts"], "app")? {
    println!("{}", entry?.relative());
}
// src/index.ts
// src/generated/api.ts
// src/lib/util.ts
```

[Finding files](../../guide/walking.md) explains all of this with examples.

## `WalkOptions`

```rust
pub struct WalkOptions {
    pub cwd: PathBuf,
    pub dot: bool,
    pub case_insensitive: bool,
    pub follow_symlinks: bool,
    pub ignore: Vec<String>,
}

impl WalkOptions {
    pub fn new(cwd: impl Into<PathBuf>) -> Self;
}
```

| Field              | Default | What it does                                                                                                        |
| ------------------ | ------- | ------------------------------------------------------------------------------------------------------------------- |
| `cwd`              | `.`     | The folder to walk. Patterns are relative to it.                                                                    |
| `dot`              | `false` | Lets wildcards match names that start with `.`. In patterns that leave files out, they match such names either way. |
| `case_insensitive` | `false` | Makes letters match in any case, and finds every spelling on any disk.                                              |
| `follow_symlinks`  | `true`  | Follows symbolic links. `false` returns links as they are, and enters one only when a pattern goes on below it.     |
| `ignore`           | empty   | More patterns for files to leave out, the same as `!` patterns. An entry cannot start with `!`.                     |

`WalkOptions::new(cwd)` gives the defaults with that folder, and `WalkOptions::default()` walks `.`.

```rust
let opts = WalkOptions { dot: true, ..WalkOptions::new("app") };
```

## `DirEntry`

A file that the walk found.

```rust
impl DirEntry {
    pub fn path(&self) -> &Path;
    pub fn into_path(self) -> PathBuf;
    pub fn relative(&self) -> Cow<'_, str>;
    pub fn file_name(&self) -> &OsStr;
    pub fn file_type(&self) -> FileType;
    pub fn depth(&self) -> usize;
    pub fn metadata(&self) -> io::Result<Metadata>;
}
```

| Method        | What it gives                                                                        |
| ------------- | ------------------------------------------------------------------------------------ |
| `path()`      | The absolute path.                                                                   |
| `into_path()` | The same, owned.                                                                     |
| `relative()`  | The path below `cwd`, with `/` on every platform (`src/a.ts`).                       |
| `file_name()` | The last part of the path.                                                           |
| `file_type()` | Its type. A link has its target's type, or is a symlink when links are not followed. |
| `depth()`     | How deep it is. The files right in `cwd` are at depth 1.                             |
| `metadata()`  | Its metadata, links not followed.                                                    |

## `WalkError`

The reason a walk could not start, or could not read a path.

```rust
#[non_exhaustive]
pub enum WalkError {
    InvalidPattern {
        pattern: String, // the pattern as you wrote it
        reason: String, // what is wrong with it
        source: Option<GlobError>,
    },
    Io {
        path: PathBuf, // the folder being read, or the path that failed
        source: io::Error,
    },
}
```

- `source` of `InvalidPattern` is the [`GlobError`](./globstar.md#globerror) behind it. It is `None` when the walker refuses a pattern itself, such as one that starts with `/` or goes above `cwd` with `..`.
- A pattern over the size limit is cut in `pattern` to its first 64 characters and `…`.
- When the walker changed a pattern before reading it, such as `./src/[a`, `reason` ends with `(read as 'src/[a')`, and the `at` of the `GlobError` counts in that text.
- It implements `Display` and `std::error::Error`, and `source()` gives the error behind it, when there is one.

```rust
for entry in Walk::new("src/**", "app")? {
    match entry {
        Ok(entry) => println!("{}", entry.relative()),
        Err(err) => eprintln!("{err}"), // a read error: the walk goes on
    }
}
```
