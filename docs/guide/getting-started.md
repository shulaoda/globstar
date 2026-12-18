# Getting started

## Install

::: code-group

```sh [JavaScript]
vp add @globstar/core   # match paths
vp add @globstar/walk   # find files
```

```sh [Rust]
cargo add globstar        # match paths
cargo add globstar-walk   # find files
```

:::

## Pattern syntax

| Write         | To match                        | Example       |
| ------------- | ------------------------------- | ------------- |
| `*`           | any name, or any part of a name | `*.md`        |
| `**`          | any number of folders           | `src/**/*.ts` |
| `?`           | one character                   | `file?.txt`   |
| `[abc] [a-z]` | one character from a set        | `v[0-9].txt`  |
| `{a,b}`       | one item from a list            | `*.{js,ts}`   |
| `\`           | the next character as it is     | `\*.md`       |

## Match paths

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

## Find files on disk

::: code-group

```js [JavaScript]
import { glob } from "@globstar/walk";

for (const file of await glob(["src/**/*.ts", "!**/*.test.ts"])) {
  console.log(file);
}
// src/index.ts
// src/lib/util.ts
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

- The walk starts in the current folder.
- A pattern that starts with `!` excludes files.
- The returned paths are relative to that folder and use `/` as the separator.

## Options

| Option                                 | Default                                       | What it does                                                   |
| -------------------------------------- | --------------------------------------------- | -------------------------------------------------------------- |
| `dot`                                  | `true` in the matcher, `false` in the walkers | Lets `*`, `?`, `[!…]` and `**` match names that start with `.` |
| `caseInsensitive` / `case_insensitive` | `false`                                       | Matches letters in any case                                    |

::: code-group

```js [JavaScript]
import { globstar } from "@globstar/core";
import { glob } from "@globstar/walk";

const walkOpts = { dot: true };
const all = await glob("**/*", walkOpts); // .env and the files in .github too

const matchOpts = { caseInsensitive: true };
globstar("*.MD", matchOpts)("readme.md"); // true
```

```rust [Rust]
use globstar::{CompileOptions, Glob};
use globstar_walk::{Walk, WalkOptions};

let walk_opts = WalkOptions { dot: true, ..WalkOptions::new(".") };
let all = Walk::new("**/*", walk_opts)?; // .env and the files in .github too

let match_opts = CompileOptions::default().case_insensitive(true);
assert!(Glob::new_with("*.MD", match_opts)?.is_match(b"readme.md"));
```

:::
