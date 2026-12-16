# Directory matching

`matchDir` (`match_dir` in Rust) says whether anything inside a folder can match a pattern, and whether everything inside does. A walker or a file watcher can use it to skip whole folders without reading them.

The globstar walkers already do this. You need it only when you walk a tree yourself or filter the events of a watcher.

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

Run above the `app` tree of [Finding files](./walking.md), it reads only the folder it starts in, `app` and `app/src`. It never opens `app/dist`, `app/node_modules` or `app/src/lib`, since nothing in them can match `app/src/*.ts`.

## Three facts about a folder

For a folder `d`, `matchDir` answers three questions:

| Fact              | Question                          | How sure                                           |
| ----------------- | --------------------------------- | -------------------------------------------------- |
| `matches`         | Does the path `d` itself match?   | exact                                              |
| `mayMatchBelow`   | Can some path inside `d` match?   | `false` is certain, but `true` means "perhaps"     |
| `matchesAllBelow` | Does every path inside `d` match? | `true` is certain, but `false` means "perhaps not" |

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
| `src/*.ts`    | `src/lib`      | `Pruned`     | skip it, as `*` cannot cross `/`   |
| `src/**`      | `src`          | `DescendAll` | go in, every file inside is wanted |

## Patterns that leave files out

When a pattern names files to leave out, turn the questions around. Skip a folder whole when `matchesAllBelow` is true, since everything inside is left out. When `mayMatchBelow` is false, nothing inside is left out, so stop testing this pattern there.

| Pattern              | Folder         | Verdict           | What to do                                        |
| -------------------- | -------------- | ----------------- | ------------------------------------------------- |
| `**/node_modules/**` | `node_modules` | `DescendAll`      | skip it, everything inside is left out            |
| `**/node_modules/**` | `src`          | `Descend`         | go in, some files inside may be left out          |
| `dist/**`            | `src`          | `Pruned`          | go in, and stop testing this pattern inside `src` |
| `**/*.log`           | `app.log`      | `DescendAndMatch` | go in, only the folder's name matches             |

The last row is why there are three facts and not one. `**/*.log` matches the folder name `app.log`, but not `app.log/notes.txt` inside it. So when you leave files out, skip a folder on `matchesAllBelow`, never on `matches`.

```js
const exclude = compileMatcher(["**/node_modules/**", "**/*.log"]);
DirMatch.matchesAllBelow(exclude.matchDir("node_modules")); // true
DirMatch.matchesAllBelow(exclude.matchDir("app.log")); // false
```

## Edge cases

### `dot: false` never covers a folder

With `dot: false`, a folder may hold a name that starts with `.`, which no wildcard matches. So `matchesAllBelow` is never true. If you skip folders on `matchesAllBelow`, compile the patterns that leave files out with `dot: true`.

| Pattern              | Folder         | Options      | Verdict      |
| -------------------- | -------------- | ------------ | ------------ |
| `**/node_modules/**` | `node_modules` | `dot: true`  | `DescendAll` |
| `**/node_modules/**` | `node_modules` | `dot: false` | `Descend`    |

### Patterns that end in `/`

A pattern that ends in `/`, such as `node_modules/`, matches the path `node_modules/` and not `node_modules`, so `matchDir("node_modules")` gives `Pruned`. Test such a pattern with `match("node_modules/")`. To leave out folders the way `.gitignore` does, skip a folder when `matches` or `match("node_modules/")` is true.

### Patterns that start with `!`

A `!` pattern matches what its body does not, and that cannot be known from the folder alone. So its verdict is always `Descend` or `DescendAndMatch`, and it never lets you skip a folder.

### Writing the folder path

Pass a folder path without a trailing `/`, as a directory listing gives it. Ask `matchDir("src")`, not `matchDir("src/")`, and use `""` for the top folder of a walk.

### Where to start a walk

`staticPrefixes()` gives the fixed path each pattern starts with, so a walk can begin there instead of at the top. `""` means the top folder.

```js
compileMatcher("src/**/*.ts").staticPrefixes(); // ["src"]
compileMatcher("{src,test}/*.ts").staticPrefixes(); // ["src", "test"]
compileMatcher("**/*.ts").staticPrefixes(); // [""]
```

A start keeps the pattern's spelling. With `caseInsensitive: true`, `SRC/*.ts` starts at `SRC`, which a case-sensitive disk may not have.
