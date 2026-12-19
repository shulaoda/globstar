# What is globstar?

globstar is a glob pattern matcher for Rust and JavaScript. It decides whether a path such as `src/lib/util.ts` matches a pattern such as `src/**/*.ts`. globstar also has a walker, which finds the matching files under a folder and skips the subfolders that cannot contain a match. Both languages follow one specification and give the same result for the same pattern and path.

::: tip Versions
A rule of the specification changes only in a new minor version, such as `0.2.0`. A patch version, such as `0.1.1`, adds features and fixes bugs, and every pattern, path and option accepted before keeps the result the specification gives it. So `globstar = "0.1"` in Cargo and `^0.1.0` in npm take every patch and no change of rule.
:::

## The four packages

| Package                                                          | Language   | What it does                                     |
| ---------------------------------------------------------------- | ---------- | ------------------------------------------------ |
| [`@globstar/core`](https://www.npmjs.com/package/@globstar/core) | JavaScript | Matches paths against patterns.                  |
| [`@globstar/walk`](https://www.npmjs.com/package/@globstar/walk) | JavaScript | Finds the files on disk that match the patterns. |
| [`globstar`](https://crates.io/crates/globstar)                  | Rust       | Matches paths against patterns.                  |
| [`globstar-walk`](https://crates.io/crates/globstar-walk)        | Rust       | Finds the files on disk that match the patterns. |

Use the walker to get a list of files from disk. Use the matcher when you already have the paths, for example to decide which files a config setting applies to, as linters and formatters do.

## Why one set of rules

Glob libraries differ in small details: whether `a/**` matches the path `a`, whether `{a}` is a brace, whether `*` matches `.env`. A tool that matches in Rust with one library and in JavaScript with another can get two different lists of files from the same pattern.

globstar defines one set of rules in a [specification](https://github.com/shulaoda/globstar/blob/main/references/spec/GLOB_SPEC.md), and the Rust and JavaScript packages are tested against each other on the same cases.

## What patterns look like

| Pattern         | Matches                                             |
| --------------- | --------------------------------------------------- |
| `*.md`          | the `.md` files in the top folder                   |
| `src/**/*.ts`   | the `.ts` files anywhere under `src`                |
| `*.{js,ts}`     | the `.js` and `.ts` files in the top folder         |
| `!**/*.test.ts` | in a walker: leave out the test files, at any depth |

## What it does not do

- Extended globs such as `@(a|b)`.
- POSIX classes such as `[[:alpha:]]`.
- Numeric ranges such as `{1..3}`.
- Case folding that turns one letter into two, such as `ß` into `ss`.
