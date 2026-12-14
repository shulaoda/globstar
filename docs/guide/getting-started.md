# Getting started

## Install

::: code-group

```sh [JavaScript]
npm install @globstar/walk   # find files
npm install @globstar/core   # match paths
```

```sh [Rust]
cargo add globstar-walk   # find files
cargo add globstar        # match paths
```

:::

The JavaScript packages need Node 22 or newer. `@globstar/core` has no Node imports, so it also runs in Deno, Bun and the browser.

## Find files

::: code-group

```js [JavaScript]
import { glob } from "@globstar/walk";

const files = await glob(["src/**/*.ts", "!**/*.test.ts"]);
// ["src/index.ts", "src/lib/util.ts"]
```

```rust [Rust]
use globstar_walk::Walk;

for entry in Walk::from_patterns(["src/**/*.ts", "!**/*.test.ts"], ".")? {
    println!("{}", entry?.relative());
}
// src/index.ts
// src/lib/util.ts
```

:::

- The walk starts in the current folder. Pass `cwd` (in Rust, the second argument) to start somewhere else.
- A pattern that starts with `!` leaves files out.
- The paths you get back are relative to that folder, with `/`. Pass `absolute: true` for absolute ones (in Rust, `entry.path()`).
- Wildcards skip names that start with `.`, such as `.env` or `.git`. Write the dot yourself, or pass `dot: true`.

[Finding files](./walking.md) explains the walker in full.

## Match a path

::: code-group

```js [JavaScript]
import { globstar } from "@globstar/core";

const isTest = globstar("**/*.test.ts");
isTest("src/app.test.ts"); // true
isTest("src/app.ts"); // false
```

```rust [Rust]
use globstar::Glob;

let is_test = Glob::new("**/*.test.ts")?;
assert!(is_test.is_match(b"src/app.test.ts"));
assert!(!is_test.is_match(b"src/app.ts"));
```

:::

Compile a pattern once and keep it: compiling does the slow part, and each match after that is quick. A Rust `Glob` can be shared between threads.

The matcher only compares text. It never looks at the disk, so `src/a.ts` and `./src/a.ts` are two different paths to it. [Matching paths](./matching.md) has the details.

## The rules in one table

| Write         | To match                        | Example       |
| ------------- | ------------------------------- | ------------- |
| `*`           | any name, or any part of a name | `*.md`        |
| `**`          | any number of folders           | `src/**/*.ts` |
| `?`           | one character                   | `file?.txt`   |
| `[abc] [a-z]` | one character from a set        | `v[0-9].txt`  |
| `{a,b}`       | one item from a list            | `*.{js,ts}`   |
| `\`           | the next character as it is     | `\*.md`       |

`*` never goes past a `/`; only `**` crosses folders. [Pattern basics](./syntax.md) has examples of each one.

## Two options

| Option                                          | Default                                       | What it does                                                    |
| ----------------------------------------------- | --------------------------------------------- | --------------------------------------------------------------- |
| `dot`                                           | `false` in the walkers, `true` in the matcher | Lets `*`, `?`, `[!…]` and `**` match names that start with `.`. |
| `caseInsensitive` (in Rust, `case_insensitive`) | `false`                                       | Makes `A` and `a` match each other (the ASCII letters only).    |

::: code-group

```js [JavaScript]
import { globstar } from "@globstar/core";
import { glob } from "@globstar/walk";

const all = await glob("**/*", { dot: true }); // .env and .github too

globstar("*.MD", { caseInsensitive: true })("readme.md"); // true
```

```rust [Rust]
use globstar::{CompileOptions, Glob};
use globstar_walk::{Walk, WalkOptions};

let opts = WalkOptions { dot: true, ..WalkOptions::new(".") };
let all = Walk::new("**/*", opts)?; // .env and .github too

let opts = CompileOptions::default().case_insensitive(true);
assert!(Glob::new_with("*.MD", opts)?.is_match(b"readme.md"));
```

:::

The defaults differ on purpose. Hiding names that start with `.` is a habit of shells and file browsers, so the walkers follow it. The matcher only compares text, and to text a `.` is a character like any other.

## Next

- [Pattern basics](./syntax.md): everything you can write in a pattern.
- [Finding files](./walking.md): leaving files out, hidden files, links and errors.
- [Playground](/playground): try patterns against your own list of paths.
