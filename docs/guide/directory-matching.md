# Directory matching

`matchDir` (`match_dir` in Rust) says whether anything inside a folder can match a pattern, and whether everything inside does. A walker or a file watcher can use it to skip whole folders without reading them.

The globstar walkers already do this. You need it only when you walk a tree yourself or filter the events of a watcher.

## A small walker

::: code-group

```js [JavaScript]
import { readdirSync } from "node:fs";
import { compileMatcher } from "@globstar/core";

function find(pattern) {
  const matcher = compileMatcher(pattern, { dot: false });
  const found = [];
  const visit = (dir) => {
    for (const entry of readdirSync(dir || ".", { withFileTypes: true })) {
      const path = dir ? `${dir}/${entry.name}` : entry.name;
      if (!entry.isDirectory()) {
        if (matcher.match(path)) found.push(path);
      } else if (matcher.matchDir(path).mayMatchBelow()) {
        visit(path); // something inside may match: go in
      }
    }
  };
  visit("");
  return found.sort();
}

find("app/src/*.ts"); // ["app/src/index.test.ts", "app/src/index.ts"]
```

```rust [Rust]
use globstar::{CompileOptions, Glob};
use std::{fs, io, path::Path};

fn visit(glob: &Glob, dir: &Path, rel: &str, found: &mut Vec<String>) -> io::Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry.file_name().into_string().unwrap();
        let path = if rel.is_empty() { name } else { format!("{rel}/{name}") };
        if !entry.file_type()?.is_dir() {
            if glob.is_match(path.as_bytes()) {
                found.push(path);
            }
        } else if glob.match_dir(path.as_bytes()).may_match_below() {
            visit(glob, &entry.path(), &path, found)?; // something inside may match: go in
        }
    }
    Ok(())
}

let glob = Glob::new_with("app/src/*.ts", CompileOptions::default().dot(false))?;
let mut found = Vec::new();
visit(&glob, Path::new("."), "", &mut found)?;
found.sort();
assert_eq!(found, ["app/src/index.test.ts", "app/src/index.ts"]);
```

:::

Run above the `app` tree of [Finding files](./walking.md), it reads only the folder it starts in, `app` and `app/src`. It never opens `app/dist`, `app/node_modules` or `app/src/lib`, since nothing in them can match `app/src/*.ts`.

## Three facts about a folder

For a folder `d`, `matchDir` answers three questions:

| Fact              | Question                          | How sure                                           |
| ----------------- | --------------------------------- | -------------------------------------------------- |
| `matches`         | Does the folder `d` itself match? | exact                                              |
| `mayMatchBelow`   | Can some path inside `d` match?   | `false` is certain, but `true` means "perhaps"     |
| `matchesAllBelow` | Does every path inside `d` match? | `true` is certain, but `false` means "perhaps not" |

"All" implies "may", so there are six possible answers. Each one has a name, its `kind`:

| Verdict              | matches | may match below | matches all below | Example                               |
| -------------------- | :-----: | :-------------: | :---------------: | ------------------------------------- |
| `Pruned`             |    ✗    |        ✗        |         ✗         | `src/**/*.ts` and the folder `lib`    |
| `Match`              |    ✓    |        ✗        |         ✗         | `src` and the folder `src`            |
| `Descend`            |    ✗    |        ✓        |         ✗         | `src/**/*.ts` and the folder `src`    |
| `DescendAndMatch`    |    ✓    |        ✓        |         ✗         | `src{,/**/*.ts}` and the folder `src` |
| `DescendAll`         |    ✗    |        ✓        |         ✓         | `dist/**/*` and the folder `dist`     |
| `DescendAllAndMatch` |    ✓    |        ✓        |         ✓         | `dist/**` and the folder `dist`       |

The result has a method for each fact:

::: code-group

```js [JavaScript]
import { compileMatcher } from "@globstar/core";

const d = compileMatcher("src/**/*.ts").matchDir("src");
d.matches(); // false
d.mayMatchBelow(); // true
d.matchesAllBelow(); // false
```

```rust [Rust]
use globstar::Glob;

let d = Glob::new("src/**/*.ts")?.match_dir(b"src");
assert!(!d.matches());
assert!(d.may_match_below());
assert!(!d.matches_all_below());
```

:::

## When a folder matches

A folder matches when its path does: the folder `src` matches the pattern `src`. It also matches when the pattern ends at the folder, with a `/` or with a `**` that stands for no names at all:

| Pattern    | The folder `src` | Why                                              |
| ---------- | ---------------- | ------------------------------------------------ |
| `src`      | matches          | the path `src` matches                           |
| `src/`     | matches          | the pattern ends at the folder with `/`          |
| `src/**`   | matches          | `**` can stand for no names, which leaves `src/` |
| `src/*`    | no match         | `*` names something inside `src`                 |
| `src/**/*` | no match         | the last `*` names something inside `src`        |

A pattern with braces counts each choice: `src/{,a}` matches the folder `src`, since one choice gives `src/`.

This is a question about the folder, not about the text `src/`. `compileMatcher("src/*").match("src/")` is true, since `*` may match an empty name, but `matchDir("src")` says the folder does not match. The other way round, `match("src")` is false for `src/**`, while the folder `src` matches it.

## Patterns that pick files

When a pattern picks the files you want, use `mayMatchBelow`. Go into a folder while it is true, and skip the folder when it is false.

| Pattern       | Folder         | Verdict   | What to do                       |
| ------------- | -------------- | --------- | -------------------------------- |
| `src/**/*.ts` | `src`          | `Descend` | go in                            |
| `src/**/*.ts` | `node_modules` | `Pruned`  | skip it                          |
| `src/*.ts`    | `src/lib`      | `Pruned`  | skip it, as `*` cannot cross `/` |

## Patterns that leave files out

When a pattern names files to leave out, use `matchesAllBelow`. Skip a folder whole when it is true, since everything inside is left out. Otherwise go in and test the files.

| Pattern              | Folder         | Verdict              | What to do                            |
| -------------------- | -------------- | -------------------- | ------------------------------------- |
| `**/node_modules/**` | `node_modules` | `DescendAllAndMatch` | skip it                               |
| `**/node_modules/**` | `src`          | `Descend`            | go in                                 |
| `**/*.log`           | `app.log`      | `DescendAndMatch`    | go in, only the folder's name matches |

```js
const exclude = compileMatcher(["**/node_modules/**", "**/*.log"]);
exclude.matchDir("node_modules").matchesAllBelow(); // true
exclude.matchDir("app.log").matchesAllBelow(); // false
```

## Edge cases

### `dot: false` never covers a folder

With `dot: false`, wildcards do not match names that start with `.`. In a pattern that leaves files out, those names are kept.

Take the pattern `**/node_modules/**` and a folder `node_modules` that holds two files:

| File                    | `dot: true` | `dot: false` |
| ----------------------- | ----------- | ------------ |
| `node_modules/a.js`     | left out    | left out     |
| `node_modules/.cache/x` | left out    | kept         |

With `dot: true`, everything inside is left out, so `matchesAllBelow` is true and the folder can be skipped. With `dot: false`, `.cache/x` is kept, so `matchesAllBelow` is false, and skipping the folder would lose that file. Any folder may hold such a name, so under `dot: false`, `matchesAllBelow` is never true for a pattern without `!`.

So compile the patterns that leave files out with `dot: true`. The globstar walkers compile `ignore` entries and `!` patterns this way.

### Patterns that end in `/`

A pattern that ends in `/`, like `node_modules/`, matches the folder and nothing inside it. So `matchDir("node_modules")` gives `Match`, and `matchesAllBelow` is false. To leave out everything inside, write `node_modules/**`, which is how the globstar walkers read `node_modules/`.

### Patterns that start with `!`

A `!` pattern matches what its body does not, the folder itself included. When everything inside a folder matches the body, nothing inside matches the `!` pattern, and the verdict is `Pruned` or `Match`. When nothing inside can match the body, everything inside matches the `!` pattern, and the verdict is `DescendAll` or `DescendAllAndMatch`.

| Pattern    | Folder | Verdict              |
| ---------- | ------ | -------------------- |
| `!**/*.ts` | `src`  | `DescendAndMatch`    |
| `!dist/**` | `src`  | `DescendAllAndMatch` |
| `!dist/**` | `dist` | `Pruned`             |
| `!dist/`   | `dist` | `DescendAll`         |

`dist/**` matches the folder `dist` and everything inside it, so `!dist/**` matches none of them. `dist/` matches only the folder, so `!dist/` matches everything inside it.

With `dot: false`, `!dist/**` gives `Descend` at `dist`. There `dist/**` leaves out names that start with `.`, like `dist/.cache`, and `!dist/**` matches them.

### Writing the folder path

A trailing `/` makes no difference: `src`, `src/` and `src//` ask about the same folder, and on Windows so do `src\` and `src/\`. Use `""` for the top folder of a walk.
