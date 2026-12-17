# Compared with other tools

Moving patterns from another tool? This page lists where globstar answers differently from picomatch, globset (Rust), fast-glob (the npm walker and the Rust crate, which differ) and doublestar (Go), with Bash as the reference most glob dialects started from. Each section has a table across the tools, then globstar's own answers. The last section compares the walkers with the npm walkers you may be moving from.

::: tip What the other columns mean
Every cell for another tool comes from the same runs as [GLOB_SPEC Appendix A](https://github.com/shulaoda/globstar/blob/main/references/spec/GLOB_SPEC.md): Bash 5.2.37 with `shopt -s globstar`, picomatch 4.0.7, globset 0.4.22 with `literal_separator(true)`, fast-glob 3.3.3 from npm (as a walker), the fast-glob crate 1.1.2 and doublestar v4.10.3. Windows cells come from a simulated platform, and tools change between versions. The globstar column is checked against `@globstar/core`, and each section shows the examples. The comparison does not include minimatch or gitignore. For every case the libraries' own test suites assert, and where globstar answers differently, see [`fixtures/ecosystem/`](https://github.com/shulaoda/globstar/blob/main/fixtures/ecosystem/README.md).
:::

`partial` is conditional, and the cell says how. `n/a` means the row does not apply to that tool.

## Options

| Behavior         | globstar                            | Bash                  | picomatch       | globset                    | fast-glob (npm)             | fast-glob (crate)   | doublestar                                     |
| ---------------- | ----------------------------------- | --------------------- | --------------- | -------------------------- | --------------------------- | ------------------- | ---------------------------------------------- |
| `dot` default    | `true` (matcher) / `false` (walker) | `false`               | `false`         | `true` (no concept)        | `false`                     | `true` (no concept) | `true` (`Glob`: `WithNoHidden()`)              |
| Case-insensitive | Unicode, default `false`            | `shopt -s nocaseglob` | `nocase` option | `case_insensitive` builder | `caseSensitiveMatch: false` | no                  | `WithCaseInsensitive()` (`Glob` only), Unicode |

In globstar:

| Pattern    | Path       | Options                 | Match? |
| ---------- | ---------- | ----------------------- | ------ |
| `*`        | `.env`     |                         | ✓      |
| `*`        | `.env`     | `dot: false`            | ✗      |
| `*.ts`     | `MAIN.TS`  | `caseInsensitive: true` | ✓      |
| `café.txt` | `CAFÉ.txt` | `caseInsensitive: true` | ✓      |

The matcher defaults to `dot: true`, and the walkers default to `dot: false`. See [Matching paths](./matching.md#options).

## Recursive wildcard

| Behavior                               | globstar        | Bash                 | picomatch                     | globset                        | fast-glob (npm)                    | fast-glob (crate) | doublestar               |
| -------------------------------------- | --------------- | -------------------- | ----------------------------- | ------------------------------ | ---------------------------------- | ----------------- | ------------------------ |
| `a/**` matches `a`                     | no              | partial (lists `a/`) | yes (no with `strictSlashes`) | no                             | partial (walker: no, matcher: yes) | no                | yes                      |
| `**` in braces judged on the expansion | yes             | yes (expands first)  | no (branch-local `.*`)        | no                             | yes (expands first)                | no                | partial (not `**{/a,b}`) |
| `**` in a single-branch brace `{**}`   | degrades to `*` | degrades to `*`      | keeps globstar                | a group where `**` acts as `*` | keeps globstar                     | a group (= `**`)  | a group (= `**`)         |

In globstar:

| Pattern       | Path           | Match? | Why                                                   |
| ------------- | -------------- | ------ | ----------------------------------------------------- |
| `src/a**b.ts` | `src/ax/yb.ts` | ✗      | `**` is not a whole name here, so it acts as `*`      |
| `a/**`        | `a`            | ✗      | `a/**` needs the `a/` prefix                          |
| `a/**`        | `a/`           | ✓      | `a/` plus nothing                                     |
| `a{**,x}b`    | `ay/zb`        | ✗      | the expansion `a**b` has no whole-name `**`           |
| `{**,x}/b`    | `b`            | ✓      | the expansion `**/b` keeps a real `**`                |
| `{**}`        | `{a}`          | ✓      | one branch, so the braces are literal and `**` is `*` |
| `{**}`        | `{a/b}`        | ✗      | same reason: `*` does not cross `/`                   |
| `**/*.ts`     | `/a/b.ts`      | ✓      | a leading `**/` also accepts absolute paths           |

A brace means "any one of these". globstar judges each `**` as if the brace were already expanded, so the text around it in the expansion decides whether it is a real `**`. To match a directory and everything below it, write `{a,a/**}`. See [Recursive wildcard](./globstar.md) and [Braces](./braces.md).

## Character classes

| Behavior                | globstar          | Bash          | picomatch                          | globset       | fast-glob (npm)      | fast-glob (crate) | doublestar                            |
| ----------------------- | ----------------- | ------------- | ---------------------------------- | ------------- | -------------------- | ----------------- | ------------------------------------- |
| POSIX character classes | no                | yes           | yes                                | yes           | yes                  | no                | no                                    |
| `[/]` inside a class    | parse error       | literal       | partial (`/` or the literal text)  | never matches | never matches        | never matches     | partial (`Match`: `/`, `Glob`: error) |
| POSIX first-`]` rule    | yes               | yes           | yes                                | yes           | yes                  | yes               | no (error)                            |
| `[!a]` same as `[^a]`   | yes (both negate) | yes           | no (only `[^a]`), yes with `posix` | yes           | yes                  | yes               | yes                                   |
| `?` and a class take    | one character     | one character | one UTF-16 code unit               | one byte      | one UTF-16 code unit | one byte          | one character                         |

In globstar:

| Pattern       | Path     | Match?                     |
| ------------- | -------- | -------------------------- |
| `[[:alpha:]]` | `a`      | ✗                          |
| `[/]`         |          | error: `UnterminatedClass` |
| `[]a]`        | `]`      | ✓                          |
| `[!a].ts`     | `b.ts`   | ✓                          |
| `[!a].ts`     | `a.ts`   | ✗                          |
| `[é].txt`     | `é.txt`  | ✓                          |
| `?.txt`       | `😀.txt` | ✓                          |

A class can never hold `/`, so `[/]` fails to compile instead of silently matching nothing. A `]` right after `[`, `[!` or `[^` is a member, not the end. `?` and a class take one whole character, as in Bash. picomatch takes one UTF-16 unit, so its `?` does not match `😀`. globset and the fast-glob crate take one byte. See [Character classes](./character-classes.md).

## Braces

| Behavior               | globstar | Bash | picomatch | globset | fast-glob (npm) | fast-glob (crate) | doublestar |
| ---------------------- | -------- | ---- | --------- | ------- | --------------- | ----------------- | ---------- |
| Brace ranges `{1..10}` | no       | yes  | yes       | no      | yes             | no                | no         |
| Brace nesting          | ≤ 32     | yes  | yes       | ≤ 100   | yes             | ≤ 10              | yes        |

In globstar:

| Pattern           | Path             | Match? |
| ----------------- | ---------------- | ------ |
| `file{1..3}.txt`  | `file2.txt`      | ✗      |
| `file{1..3}.txt`  | `file{1..3}.txt` | ✓      |
| `file{1,2,3}.txt` | `file2.txt`      | ✓      |

There are no ranges. `{1..3}` has no comma, so it is a one-branch brace and stays literal text. List the values instead. Nesting deeper than 32 levels is a `BraceNestingTooDeep` error, see [Errors and limits](./errors.md).

## Other syntax

| Behavior                 | globstar     | Bash                     | picomatch                  | globset                      | fast-glob (npm)         | fast-glob (crate)              | doublestar                  |
| ------------------------ | ------------ | ------------------------ | -------------------------- | ---------------------------- | ----------------------- | ------------------------------ | --------------------------- |
| Extglobs                 | no (literal) | yes (`shopt -s extglob`) | yes                        | no                           | yes                     | no                             | no                          |
| Leading-`!` negation     | yes          | n/a                      | yes                        | no (literal)                 | yes (an ignore pattern) | yes                            | no (literal)                |
| `/` required in patterns | yes          | n/a                      | yes                        | partial (`backslash_escape`) | yes                     | yes                            | partial (`PathMatch`)       |
| `\` is always the escape | yes          | yes                      | yes                        | partial (`backslash_escape`) | yes                     | yes                            | partial (`PathMatch`)       |
| Stray `]`, `}`, `)`      | literal      | literal                  | literal                    | `}` is an error              | literal                 | literal                        | partial (`}`: `Glob` error) |
| Unclosed constructs      | parse error  | literal                  | partial (`strictBrackets`) | error                        | partial (no error)      | no match (`validate()` errors) | error                       |

In globstar:

| Pattern       | Path          | Match?                     |
| ------------- | ------------- | -------------------------- |
| `@(a\|b).ts`  | `a.ts`        | ✗                          |
| `@(a\|b).ts`  | `@(a\|b).ts`  | ✓                          |
| `!*.test.ts`  | `a.ts`        | ✓                          |
| `src\main.ts` | `src/main.ts` | ✗                          |
| `\*.md`       | `*.md`        | ✓                          |
| `\*.md`       | `a.md`        | ✗                          |
| `a]b`         | `a]b`         | ✓                          |
| `file(1).txt` | `file(1).txt` | ✓                          |
| `{a,b`        |               | error: `UnterminatedBrace` |
| `[abc`        |               | error: `UnterminatedClass` |

Extglob syntax such as `@(a|b)` is plain text. In a pattern, `/` is the only separator and `\` always escapes the next character, so `src\main.ts` means `srcmain.ts`. An unclosed `[` or `{` is a hard error, never a silent fallback to literal text. See [Pattern basics](./syntax.md).

## Paths and directories

| Behavior                                 | globstar          | Bash | picomatch                  | globset  | fast-glob (npm) | fast-glob (crate)                    | doublestar             |
| ---------------------------------------- | ----------------- | ---- | -------------------------- | -------- | --------------- | ------------------------------------ | ---------------------- |
| `\` in a path is a separator             | platform          | no   | partial (`windows` option) | platform | n/a (walker)    | platform (`std::path::is_separator`) | platform (`PathMatch`) |
| `match_dir` API                          | yes (first-class) | n/a  | no                         | no       | no              | no                                   | no                     |
| `*` and `**` match `.` and `..` (dot on) | yes               | no   | no                         | yes      | no              | yes                                  | yes                    |

In globstar:

| Call                                               | Result                                      |
| -------------------------------------------------- | ------------------------------------------- |
| `compileMatcher("src/*.ts").match("src\\main.ts")` | `false` on macOS / Linux, `true` on Windows |
| `compileMatcher("src/**/*.ts").matchDir("src")`    | kind `Descend`                              |
| `compileMatcher("src/**/*.ts").matchDir("tests")`  | kind `Pruned`                               |

With `dot: true`, the matcher's default, `*` and `**` also match the names `.` and `..`, so `public/**` matches `public/../secret.txt`. picomatch never matches them. Normalize a path from outside before you match it. The walkers never see such names.

A `\` in a path counts as a separator only on Windows. `matchDir` tells a walker whether a directory can hold matches, so it can skip whole subtrees. See [Matching paths](./matching.md#separators) and [Directory matching](./directory-matching.md).

## Finding files

The walkers are compared here with fast-glob 3.3.3, tinyglobby 0.2.17, node-glob 15.0.3 and the `fs.glob` of Node 26.0.0, each with its defaults, measured on macOS. The same option has these names:

| What                      | globstar                     | fast-glob                   | tinyglobby                  | node-glob                    | `fs.glob`           |
| ------------------------- | ---------------------------- | --------------------------- | --------------------------- | ---------------------------- | ------------------- |
| The folder to walk        | `cwd`                        | `cwd`                       | `cwd`                       | `cwd`                        | `cwd`               |
| Names that start with `.` | `dot`                        | `dot`                       | `dot`                       | `dot`                        | none: write the `.` |
| Leave paths out           | `ignore`, or `!` in the list | `ignore`, or `!`            | `ignore`, or `!`            | `ignore`                     | `exclude`           |
| Either case               | `caseInsensitive`            | `caseSensitiveMatch: false` | `caseSensitiveMatch: false` | `nocase`                     | none                |
| Follow links              | `followSymlinks`             | `followSymbolicLinks`       | `followSymbolicLinks`       | `follow`                     | none                |
| Absolute paths            | `absolute`                   | `absolute`                  | `absolute`                  | `absolute`                   | none                |
| Folders in the result     | never                        | `onlyFiles: false`          | `onlyFiles: false`          | always, unless `nodir: true` | always              |
| Depth limit               | none                         | `deep`                      | `deep`                      | `maxDepth`                   | none                |

With their defaults they also return different paths. The folder holds `src/a.ts`, `src/b.test.ts`, `dist/a.js`, `dist/sub/b.js`, `.github/ci.yml` and a link `link` to `src`:

| Case                                                                         | globstar            | fast-glob      | tinyglobby          | node-glob | `fs.glob` |
| ---------------------------------------------------------------------------- | ------------------- | -------------- | ------------------- | --------- | --------- |
| `*` returns the folders                                                      | no                  | no             | no                  | yes       | yes       |
| `dist` returns                                                               | nothing             | nothing        | the files in `dist` | `dist`    | `dist`    |
| `dist/` returns                                                              | the files in `dist` | nothing        | the files in `dist` | `dist`    | `dist`    |
| `!**/*.test.ts` in the list leaves out `src/b.test.ts`                       | yes                 | yes            | yes                 | no        | no        |
| Leaving out `dist` leaves out `dist/a.js`                                    | no                  | yes            | yes                 | no        | yes       |
| Leaving out `dist/*` also leaves out `dist/sub/b.js`                         | no                  | no             | yes                 | no        | yes       |
| Leaving out `**/*.yml` also leaves out `.github/ci.yml` from `.github/*.yml` | yes                 | yes            | no                  | yes       | no        |
| `src/A*.ts` finds `src/a.ts`                                                 | no                  | no             | no                  | yes       | yes       |
| `**/*.ts` goes into `link`                                                   | yes                 | yes            | yes                 | no        | no        |
| A folder it may not read                                                     | `Io` error          | `EACCES` error | skipped             | skipped   | skipped   |
| An unknown option                                                            | `TypeError`         | ignored        | ignored             | ignored   | ignored   |

node-glob and `fs.glob` ignore case on macOS and Windows, and `nocase: false` turns this off in node-glob. With `suppressErrors: true`, fast-glob skips a folder it may not read. globstar has no such option, and its errors are in [Finding files](./walking.md#errors). The rule for leaving a folder out is in [WALKER_SPEC](https://github.com/shulaoda/globstar/blob/main/references/spec/WALKER_SPEC.md) Appendix A, with more walkers.
