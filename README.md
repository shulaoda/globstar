<h1 align="center">globstar</h1>

<div align="center">

[![MIT licensed][badge-license]][url-license]
[![npm version][badge-npm]][url-npm]
[![crates.io version][badge-crates]][url-crates]
[![CI][badge-ci]][url-ci]

</div>

<p align="center">A compiled, segment-based glob matcher, identical in Rust and JavaScript.</p>

[badge-license]: https://img.shields.io/badge/license-MIT-blue.svg
[url-license]: ./LICENSE
[badge-npm]: https://img.shields.io/npm/v/%40globstar%2Fcore?label=npm
[url-npm]: https://www.npmjs.com/package/@globstar/core
[badge-crates]: https://img.shields.io/crates/v/globstar?label=crates.io
[url-crates]: https://crates.io/crates/globstar
[badge-ci]: https://github.com/shulaoda/globstar/actions/workflows/ci.yml/badge.svg
[url-ci]: https://github.com/shulaoda/globstar/actions/workflows/ci.yml

Rust and JavaScript each have several glob libraries, and no two agree
on every edge case: a `**` beside text, a brace that crosses a `/`, a
leading dot, a class, a stray separator. A tool that matches in one
language and again in the other gets two sets of files. `globstar` is
one dialect, written down as a spec and implemented in both languages,
with the same answer for every pattern and path. The spec decides each
answer: a shared corpus of expected answers runs against both
implementations, and a fuzzer compares them on random input.

```
crates/globstar          — Rust matcher published as globstar
crates/globstar-walk     — Rust filesystem walker built on globstar
packages/globstar        — JavaScript matcher published as @globstar/core
packages/globstar-walk   — JavaScript walker published as @globstar/walk
```

## Syntax

| Syntax           | Meaning                                                                                                                                                                                                               |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `?`              | One character that is not a separator. A character is a whole code point, not a byte, so `?` matches `é` and `汉`.                                                                                                    |
| `*`              | Zero or more characters within one segment.                                                                                                                                                                           |
| `**`             | Zero or more whole segments, when it is a segment by itself: `a/**/b` matches `a/b` and `a/x/y/b`. Next to other text it is a `*`. `a/**` does not match `a`, and `**/x` matches `/x`.                                |
| `/`              | Exactly one separator, so `a/b` does not match `a//b`. A run of separators is accepted only where a `**` takes it: `a/**/b` matches `a//b`.                                                                           |
| `[abc]`, `[a-z]` | One character from the set or the range. `[!abc]` and `[^abc]` match any character but those. A class never matches a separator, and a `/` inside a class is an error.                                                |
| `{a,b}`          | One of the branches. A branch may hold any other syntax, a `/` and nested braces included, or be empty: `file{,.bak}` matches `file` and `file.bak`. `{a}`, with no comma, is not a brace and matches the text `{a}`. |
| `!`              | At the start, negates the whole pattern, and `!!` cancels it. Anywhere else `!` is a literal character.                                                                                                               |
| `\`              | Makes the next character literal, as in `\*` and `\{`. It escapes on every platform, Windows included. `\/` and a `\` at the end are errors.                                                                          |

## Options

| Option                                    | Meaning                                         | Matcher | Walker  |
| ----------------------------------------- | ----------------------------------------------- | ------- | ------- |
| `dot`                                     | A wildcard may take the `.` that starts a name. | `true`  | `false` |
| `case_insensitive` (JS `caseInsensitive`) | Letters match in any case.                      | `false` | `false` |

## Limits

A pattern is at most 64 KiB long, and its braces nest at most 32 deep.
In a union these limits apply to each member alone. Every pattern within
them compiles, in time and memory bounded by its length, however many
expansions its braces have.

## Documentation

Guide, playground and the spec: **<https://globstar.void.app>**

## Versioning

From `0.1.0` on, the version number tells what a release may change.

- A minor version (`0.2.0`, `0.3.0`, …) may change a rule of the specs:
  what a pattern, path or option accepted before gives, such as a match,
  an error or the files a walk returns. It may also change the public API
  in a way that breaks code.
- A patch version (`0.1.1`, `0.1.2`, …) adds features, fixes code that
  does not follow the specs, and makes things faster or clearer. Input
  accepted before keeps the result the specs give it. A pattern refused
  before may become valid.

So `globstar = "0.1"` in Cargo and `^0.1.0` in npm take every patch and
no change of rule. The crate's `#[doc(hidden)]` modules and `internals`
feature exist for its tests and are outside this promise.
