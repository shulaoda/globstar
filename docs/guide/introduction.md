# What is globstar?

globstar matches glob patterns such as `src/**/*.ts` against file paths, and it finds the files on disk that those patterns match. It works the same way in Rust and in JavaScript: give both the same pattern and the same path, and they give the same answer.

## The four packages

| Package                                                          | Language   | What it does                                                                         |
| ---------------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------ |
| [`@globstar/walk`](https://www.npmjs.com/package/@globstar/walk) | JavaScript | Finds the files under a folder that your patterns match.                             |
| [`@globstar/core`](https://www.npmjs.com/package/@globstar/core) | JavaScript | Tells you whether a path matches. It never touches the disk, so it runs in browsers. |
| [`globstar-walk`](https://crates.io/crates/globstar-walk)        | Rust       | Finds the files under a folder that your patterns match.                             |
| [`globstar`](https://crates.io/crates/globstar)                  | Rust       | Tells you whether a path matches.                                                    |

Use a walker when you want a list of files from the disk. Use the matcher when you already have the paths: from a file watcher, an archive, a list in a config file.

## Why one set of rules

Glob libraries all differ a little. Does `a/**` match the folder `a`? Is `{a}` a brace? Does `*` match `.env`? A tool that matches in Rust and again in JavaScript, with a different library on each side, can get two different lists of files from one pattern.

globstar has one set of rules, written down in a [spec](https://github.com/shulaoda/globstar/blob/main/references/spec/GLOB_SPEC.md), and the Rust and JavaScript packages are tested against each other on the same cases.

## What patterns look like

| Pattern         | Matches                                             |
| --------------- | --------------------------------------------------- |
| `*.md`          | the `.md` files in the top folder                   |
| `src/**/*.ts`   | the `.ts` files anywhere under `src`                |
| `*.{js,ts}`     | the `.js` and `.ts` files in the top folder         |
| `!**/*.test.ts` | in a walker: leave out the test files, at any depth |

[Pattern basics](./syntax.md) lists everything you can write.

## What it does not do

- No extglobs such as `@(a|b)`, no named classes such as `[[:alpha:]]`, and no ranges such as `{1..3}`. Braces and `[a-z]` cover the same needs; see [what is not supported](./syntax.md#not-supported).
- No `.gitignore` files, and no rule that brings back what an earlier rule left out. A folder you exclude stays excluded.
- Case-insensitive matching covers the ASCII letters `A`–`Z` only.

::: warning Early versions
Every package is on version `0.0.x`. Any release may still change the syntax, the behavior or the API.
:::

Next: [Getting started](./getting-started.md), or try some patterns in the [playground](/playground).
