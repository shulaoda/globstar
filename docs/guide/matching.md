# Matching paths

The matcher answers one question: does this path match this pattern? It compares text only and never looks at the disk. This page covers what counts as a match, how `/` and `\` are read, and the two options.

## The whole path must match

A pattern has to cover the path from its first character to its last. It is never searched for inside a path.

| Pattern        | Path             | Match? |
| -------------- | ---------------- | :----: |
| `src/*.ts`     | `src/main.ts`    |   ✓    |
| `*.ts`         | `src/main.ts`    |   ✗    |
| `main`         | `src/main.ts`    |   ✗    |
| `README.md`    | `docs/README.md` |   ✗    |
| `**/README.md` | `docs/README.md` |   ✓    |

To match a name at any depth, start the pattern with `**/`.

## Paths are just text

The matcher does not clean paths up. It does not remove `./`, resolve `..` or follow links, so `./src/a.ts` and `src/a.ts` are different paths to it.

| Pattern      | Path          | Options      | Match? |
| ------------ | ------------- | ------------ | :----: |
| `src/a.ts`   | `./src/a.ts`  |              |   ✗    |
| `src/*/a.ts` | `src/../a.ts` |              |   ✓    |
| `src/*/a.ts` | `src/../a.ts` | `dot: false` |   ✗    |

::: warning `*` can match `..`
With the default `dot: true`, `*` matches the names `.` and `..` like any others. So `src/*/a.ts` matches `src/../a.ts`, a file that is not in `src` at all. Clean up paths that come from users (for example with `path.normalize`) before you match them.
:::

## `/` and `\` {#separators}

**In a pattern**, `/` is the only separator, on every platform, and `\` is always an escape. So the pattern `src\main.ts` matches `srcmain.ts`, not `src/main.ts`. Change `\` to `/` in patterns written for Windows before you compile them. To put a folder path from the system into a pattern, see [Escaping a whole string](./building-patterns.md#escape).

**In a path**, `/` is a separator everywhere, and `\` is one too on Windows. In JavaScript the matcher checks `process.platform`; where there is no `process`, as in a browser, only `/` counts.

| Pattern       | Path           | macOS / Linux | Windows |
| ------------- | -------------- | :-----------: | :-----: |
| `src/*.ts`    | `src\main.ts`  |       ✗       |    ✓    |
| `src/**/*.ts` | `src\lib\a.ts` |       ✗       |    ✓    |
| `*.ts`        | `src\main.ts`  |       ✓       |    ✗    |

On macOS and Linux, `\` is an ordinary character that a file name may hold, so `*` matches it. To get the same answer on every platform, change `\` to `/` in paths before you match them.

## Options

There are two options, and every part of the syntax is always on.

| Option                                          | Default | What it does                                       |
| ----------------------------------------------- | ------- | -------------------------------------------------- |
| `dot`                                           | `true`  | Lets wildcards match a `.` at the start of a name. |
| `caseInsensitive` (in Rust, `case_insensitive`) | `false` | Makes upper and lower case ASCII letters match.    |

::: code-group

```js [JavaScript]
import { compileMatcher } from "@globstar/core";

const opts = { dot: false, caseInsensitive: true };
const matcher = compileMatcher("src/**/*.ts", opts);
matcher.match("SRC/lib/a.TS"); // true
matcher.match("src/.cache/a.ts"); // false
```

```rust [Rust]
use globstar::{CompileOptions, Glob};

let opts = CompileOptions::default().dot(false).case_insensitive(true);
let glob = Glob::new_with("src/**/*.ts", opts)?;
assert!(glob.is_match(b"SRC/lib/a.TS"));
assert!(!glob.is_match(b"src/.cache/a.ts"));
```

:::

### `dot`

With `dot: false`, names that start with `.` are hidden from wildcards: write the dot yourself to match one.

| Pattern       | Path              | Options      | Match? |
| ------------- | ----------------- | ------------ | :----: |
| `*`           | `.env`            |              |   ✓    |
| `*`           | `.env`            | `dot: false` |   ✗    |
| `.*`          | `.env`            | `dot: false` |   ✓    |
| `*.txt`       | `.txt`            | `dot: false` |   ✗    |
| `src/**/*.ts` | `src/.cache/a.ts` | `dot: false` |   ✗    |
| `**/.env`     | `app/.env`        | `dot: false` |   ✓    |

The matcher's default is `true`, because to text a `.` is a character like any other. The walkers default to `false`, like shells.

### `caseInsensitive`

With `caseInsensitive: true`, the ASCII letters `A`–`Z` and `a`–`z` match in either case. Other characters, such as `É` and `é`, must be the same.

| Pattern     | Path        | Options                 | Match? |
| ----------- | ----------- | ----------------------- | :----: |
| `*.ts`      | `MAIN.TS`   |                         |   ✗    |
| `*.ts`      | `MAIN.TS`   | `caseInsensitive: true` |   ✓    |
| `[A-Z]*.md` | `readme.md` | `caseInsensitive: true` |   ✓    |
| `café.txt`  | `CAFÉ.txt`  | `caseInsensitive: true` |   ✗    |
| `café.txt`  | `CAFé.txt`  | `caseInsensitive: true` |   ✓    |

For full Unicode case folding, lowercase both the pattern and the path yourself before you match.

## Edge cases

### Several `/` in a row

Each `/` in a pattern matches exactly one `/`. Paths with `//` are not cleaned up.

| Pattern       | Path           | Match? |
| ------------- | -------------- | :----: |
| `src/*.ts`    | `src//main.ts` |   ✗    |
| `a//b`        | `a//b`         |   ✓    |
| `src/**/*.ts` | `src//main.ts` |   ✓    |

The exception is a `/` next to a `**`, which takes a run of them; see [Recursive wildcard](./globstar.md#several-in-a-row).

### A `/` at the end

A `/` at the end of a path is part of it, like any other character.

| Pattern  | Path   | Match? |
| -------- | ------ | :----: |
| `src`    | `src/` |   ✗    |
| `src/`   | `src/` |   ✓    |
| `src/`   | `src`  |   ✗    |
| `src/**` | `src/` |   ✓    |
| `src/**` | `src`  |   ✗    |

To ask whether a folder can hold matches, use [directory matching](./directory-matching.md).

### Which dots `dot: false` hides

A `.` is hidden when it starts a name: it is the first character of the path, or it comes right after a separator. A `.` anywhere else is ordinary.

| In the pattern                        | Can it match a hidden `.`?                          |
| ------------------------------------- | --------------------------------------------------- |
| `*`, `?`, `[!x]`, `[^x]`              | no                                                  |
| a written `.` (or `\.`)               | yes                                                 |
| a class that lists `.`, such as `[.]` | yes                                                 |
| `**`                                  | no: it does not go into a name that starts with `.` |

| Pattern       | Path              | Options      | Match? |
| ------------- | ----------------- | ------------ | :----: |
| `?env`        | `.env`            | `dot: false` |   ✗    |
| `[.]env`      | `.env`            | `dot: false` |   ✓    |
| `src/**`      | `src/.git/config` | `dot: false` |   ✗    |
| `src/.git/**` | `src/.git/config` | `dot: false` |   ✓    |
| `file?txt`    | `file.txt`        | `dot: false` |   ✓    |
| `*`           | `..`              | `dot: false` |   ✗    |
| `.*`          | `..`              | `dot: false` |   ✓    |

On Windows, a `.` right after `\` is hidden too, since `\` is a separator there.

### Characters outside ASCII

`?` and a class take one whole character, however many bytes it has in UTF-8, so `?.txt` matches `é.txt` and `日.txt`. A character is one Unicode code point, which is not always one letter on screen: an `é` written as `e` and a combining accent (U+0301) is two characters.

A Rust path is a `&[u8]`, so names that are not valid UTF-8 work too. Each byte that is not part of a valid character counts as one character: `?` and `[!...]` match it, and a class such as `[ab]` never does. A JavaScript string can hold half of a UTF-16 pair (a lone surrogate): in a path it reads as `�` (U+FFFD), and in a pattern it is a `TypeError`.

| Pattern     | Path      | Match? |
| ----------- | --------- | :----: |
| `?.txt`     | `é.txt`   |   ✓    |
| `??.txt`    | `é.txt`   |   ✗    |
| `?.md`      | `日.md`   |   ✓    |
| `[日月].md` | `月.md`   |   ✓    |
| `*.md`      | `日本.md` |   ✓    |

### A leading `!` and the options

The options apply to the rest of the pattern first, and then `!` turns the answer around. So with `dot: false`, `!*` matches `.env`: `*` does not match it, and `!` turns that around.

| Pattern | Path   | Options                 | Match? |
| ------- | ------ | ----------------------- | :----: |
| `!*`    | `.env` |                         |   ✗    |
| `!*`    | `.env` | `dot: false`            |   ✓    |
| `!*.TS` | `a.ts` | `caseInsensitive: true` |   ✗    |

---

The full rules are in [GLOB_SPEC](https://github.com/shulaoda/globstar/blob/main/references/spec/GLOB_SPEC.md) §2 (characters and separators), §3 (options), §12 (dots), §13 (case) and §14 (matching a path).
