# Directory matching

`matchDir` (in Rust, `match_dir`) tells you what a pattern means for a folder: whether anything inside it can match, and whether everything inside it does. With it, your own walker or file watcher can skip whole folders without looking inside.

The globstar walkers already do this for you. Read on if you walk a tree yourself, or filter events from a watcher.

## A small walker

::: code-group

```js [JavaScript]
import { readdirSync } from "node:fs";
import { compileMatcher, DirMatch } from "@globstar/core";

function find(pattern) {
  const matcher = compileMatcher(pattern, { dot: false });
  const found = [];
  const visit = (dir) => {
    for (const entry of readdirSync(dir || ".", { withFileTypes: true })) {
      const path = dir ? `${dir}/${entry.name}` : entry.name;
      if (!entry.isDirectory()) {
        if (matcher.match(path)) found.push(path);
      } else if (DirMatch.mayMatchBelow(matcher.matchDir(path))) {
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

Run in the folder above the `app` tree of [Finding files](./walking.md), this reads the folder it starts in, `app` and `app/src`, and nothing else: `matchDir` says that nothing in `app/dist`, `app/node_modules`, `app/src/lib` or `app/src/generated` can match `app/src/*.ts`.

## Three facts about a folder

For a folder `d`, `matchDir` answers three questions:

| Fact              | Question                          | How sure                                       |
| ----------------- | --------------------------------- | ---------------------------------------------- |
| `matches`         | Does the path `d` itself match?   | exact                                          |
| `mayMatchBelow`   | Can some path inside `d` match?   | `false` is certain; `true` means "perhaps"     |
| `matchesAllBelow` | Does every path inside `d` match? | `true` is certain; `false` means "perhaps not" |

"All" implies "may", so there are six possible answers. Each one has a name:

| Verdict              | matches | may match below | matches all below | Example                               |
| -------------------- | :-----: | :-------------: | :---------------: | ------------------------------------- |
| `Pruned`             |    ✗    |        ✗        |         ✗         | `src/**/*.ts` and the folder `lib`    |
| `Match`              |    ✓    |        ✗        |         ✗         | `src` and the folder `src`            |
| `Descend`            |    ✗    |        ✓        |         ✗         | `src/**/*.ts` and the folder `src`    |
| `DescendAndMatch`    |    ✓    |        ✓        |         ✗         | `src{,/**/*.ts}` and the folder `src` |
| `DescendAll`         |    ✗    |        ✓        |         ✓         | `dist/**` and the folder `dist`       |
| `DescendAllAndMatch` |    ✓    |        ✓        |         ✓         | `**` and the folder `a`               |

Read the facts with the helpers rather than comparing names:

::: code-group

```js [JavaScript]
import { compileMatcher, DirMatch } from "@globstar/core";

const d = compileMatcher("src/**/*.ts").matchDir("src");
DirMatch.matches(d); // false
DirMatch.mayMatchBelow(d); // true
DirMatch.matchesAllBelow(d); // false
```

```rust [Rust]
use globstar::Glob;

let d = Glob::new("src/**/*.ts")?.match_dir(b"src");
assert!(!d.matches());
assert!(d.may_match_below());
assert!(!d.matches_all_below());
```

:::

## Patterns that pick files

When a pattern picks the files you want, go into a folder while `mayMatchBelow` is true, and skip it when it is false. When `matchesAllBelow` is true, every file inside is wanted, and you can stop testing them one by one.

| Pattern       | Folder         | Verdict      | What to do                         |
| ------------- | -------------- | ------------ | ---------------------------------- |
| `src/**/*.ts` | `src`          | `Descend`    | go in, test the files              |
| `src/**/*.ts` | `node_modules` | `Pruned`     | skip it                            |
| `src/*.ts`    | `src/lib`      | `Pruned`     | skip it: `*` cannot cross the `/`  |
| `src/**`      | `src`          | `DescendAll` | go in; every file inside is wanted |

## Patterns that leave files out

When a pattern names files to leave out, turn the questions around. Skip a folder whole when `matchesAllBelow` is true: everything inside is left out. When `mayMatchBelow` is false, nothing inside is left out, so stop testing this pattern there.

| Pattern              | Folder         | Verdict           | What to do                                           |
| -------------------- | -------------- | ----------------- | ---------------------------------------------------- |
| `**/node_modules/**` | `node_modules` | `DescendAll`      | skip it: everything inside is left out               |
| `**/node_modules/**` | `src`          | `Descend`         | go in: some files inside may be left out             |
| `dist/**`            | `src`          | `Pruned`          | go in, and stop testing this pattern inside `src`    |
| `**/*.log`           | `app.log`      | `DescendAndMatch` | go in: the folder's name matches, its files need not |

The last row is why there are three facts and not one. A pattern meant for files can match a folder's name, and that says nothing about the files inside: `app.log/notes.txt` does not end in `.log`. When you leave files out, skip a folder only on `matchesAllBelow`, never on `matches`.

```js
const exclude = compileMatcher(["**/node_modules/**", "**/*.log"]);
DirMatch.matchesAllBelow(exclude.matchDir("node_modules")); // true
DirMatch.matchesAllBelow(exclude.matchDir("app.log")); // false
```

## Edge cases

### `dot: false` never covers a folder

With `dot: false`, a folder can always hold a name that starts with `.`, which no wildcard matches. So `matchesAllBelow` is never true then. If you skip folders on `matchesAllBelow`, compile the patterns that leave files out with `dot: true`.

| Pattern              | Folder         | Options      | Verdict      |
| -------------------- | -------------- | ------------ | ------------ |
| `**/node_modules/**` | `node_modules` | `dot: true`  | `DescendAll` |
| `**/node_modules/**` | `node_modules` | `dot: false` | `Descend`    |
| `dist/**`            | `dist`         | `dot: false` | `Descend`    |

The globstar walkers use the `dot` you give them, and they also skip a folder that an exclude matches with or without its `/` (`dist`, `dist/`, `dist/*`, `dist/**`), under either setting.

### A folder and its trailing `/`

A folder can be written `src` or `src/`. `matchDir("src")` answers for the path `src` and for the paths inside it. It does not answer for `src/`, which is neither: ask `match("src/")` for that.

| Pattern  | Folder | Verdict   | `match("src/")` |
| -------- | ------ | --------- | :-------------: |
| `src`    | `src`  | `Match`   |        ✗        |
| `src/`   | `src`  | `Pruned`  |        ✓        |
| `src/*/` | `src`  | `Descend` |        ✗        |
| `src/*`  | `src`  | `Descend` |        ✓        |

A pattern that ends in `/` is meant for folders. To pick folders with one, take a folder when `match("src/")` is true. To leave folders out with one, the way `.gitignore` reads `node_modules/`, skip a folder when `matches` or `match("src/")` is true. The globstar walkers read their excludes this way.

### Patterns that start with `!`

A `!` pattern matches everything its body does not. What its body matches inside a folder cannot be told from the folder alone, so the verdict is always `Descend` or `DescendAndMatch`, never one that covers the folder.

| Pattern    | Folder | Verdict           |
| ---------- | ------ | ----------------- |
| `!**/*.ts` | `src`  | `DescendAndMatch` |
| `!**/*.ts` | `a.ts` | `Descend`         |

### How to write the folder path

Ask with the path as a directory listing gives it, without a trailing `/`: `matchDir("src")`, not `matchDir("src/")`, and `matchDir("C:")` for a Windows drive. The path is not cleaned up, so `matchDir("src/")` asks about a folder whose children are `src//…`. The empty string `""` is the top folder of a walk.

There is no form for the root `/` itself. `matchDir("")` is about relative paths, and `matchDir("/")` is about paths that start with `//`. At the root, go in, and do not skip it on a covering verdict.

### Where to start

`staticPrefixes()` gives the fixed start of each pattern, so a walk can begin there instead of at the top. It is cut at the last whole name, a brace gives a start for each choice (one inside another is dropped), and `""` is the top folder. In JavaScript the starts are bytes (`Uint8Array`), so this example decodes them:

```js
const starts = (pattern) =>
  compileMatcher(pattern)
    .staticPrefixes()
    .map((start) => new TextDecoder().decode(start));

starts("src/**/*.ts"); // ["src"]
starts("{src,test}/*.ts"); // ["src", "test"]
starts("**/*.ts"); // [""]
```

The starts are spelled as the pattern spells them: with `/`, and in the pattern's case. With `caseInsensitive: true`, `SRC/*.ts` matches `src/a.ts`, but its start is `SRC`, which a case-sensitive disk will not find; begin such a pattern with a class (`[Ss]rc/*.ts`) to walk from the top.

---

The full rules are in [GLOB_SPEC](https://github.com/shulaoda/globstar/blob/main/references/spec/GLOB_SPEC.md) §15 (directory matching) and §17 (static prefixes).
