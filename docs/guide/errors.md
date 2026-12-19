# Errors and limits

A pattern is checked when you compile it. If something is wrong, you get an error that says what is wrong and, when the fault has a place in the pattern, where it starts. Once a pattern compiles, matching never fails.

## Catching an error

::: code-group

```js [JavaScript]
import { compileMatcher, GlobError } from "@globstar/core";

try {
  compileMatcher("src/[a-z.ts");
} catch (err) {
  if (!(err instanceof GlobError)) throw err;
  err.kind; // "UnterminatedClass"
  err.at; // 4
}
```

```rust [Rust]
use globstar::{Glob, GlobError};

match Glob::new("src/[a-z.ts") {
    Ok(glob) => println!("{}", glob.is_match(b"src/a.ts")),
    Err(GlobError::UnterminatedClass { at }) => eprintln!("unclosed `[` at byte {at}"),
    Err(err) => eprintln!("bad pattern: {err}"),
}
```

:::

In JavaScript, the error is a `GlobError`. Its `kind` names the problem, and its `message` explains it: ``unterminated character class at position 4: no `]` before a `/` or the end of the pattern``.

In Rust, `GlobError` is an enum with one variant per kind, plus `InMember { index, error }` for a pattern in a list. It implements `std::error::Error`, so `?` works. It is `#[non_exhaustive]`, so a `match` on it needs a `_` arm.

In JavaScript, a pattern or path that is not a string throws a `TypeError`, not a `GlobError`. So does a pattern that holds a lone surrogate (half of a UTF-16 pair).

## Error kinds

| Kind                  | When                                                          | Example                      | Extra fields        |
| --------------------- | ------------------------------------------------------------- | ---------------------------- | ------------------- |
| `UnterminatedClass`   | a `[` has no `]` before the next `/` or the end               | `src/[a-z.ts`, `[]`, `[/]`   | `at`                |
| `UnterminatedBrace`   | a `{` has no `}`                                              | `src/{a,b.ts`                | `at`                |
| `InvalidRange`        | a range in a class goes down                                  | `[z-a]`                      | `at`, `low`, `high` |
| `EscapedSeparator`    | the pattern holds `\/`, which no file name can contain        | `a\/b`                       | `at`                |
| `TrailingBackslash`   | the pattern ends in a single `\`                              | `foo\`                       | –                   |
| `Empty`               | the pattern is empty, or holds nothing but `!`                | `""`, `!`                    | –                   |
| `TooLong`             | the pattern is longer than 65,536 bytes                       | `"a".repeat(65537)`          | `len`, `max`        |
| `BraceNestingTooDeep` | braces nest more than 32 deep                                 | `{a,{a,{a,…}}}`              | `max`               |
| `EmptyPatternSet`     | a list of patterns is empty                                   | `compileMatcher([])`         | –                   |
| `NegatedInUnion`      | a list holds a negated pattern (an odd number of leading `!`) | `compileMatcher(["!*.log"])` | `index`, `pattern`  |

- `at` is where the problem starts. In JavaScript it is a string index, so `pattern.slice(at)` starts at the fault. In Rust it counts bytes of UTF-8, so `&pattern[at..]` does. For `é/[a` it is `2` in JavaScript and `3` in Rust, because `é` is one UTF-16 unit and two bytes.
- `low` and `high` are the two ends of the range: code points in JavaScript, so `[z-a]` gives `low: 122` and `high: 97`, and `char`s in Rust (`'z'` and `'a'`).
- `len` is the pattern's length in bytes, and `max` is the limit it went past.

### Which forms are fine

An error means the pattern cannot mean anything. Text that has a plain meaning compiles:

| Pattern       | Path          | Match? |
| ------------- | ------------- | :----: |
| `a]b`         | `a]b`         |   ✓    |
| `{a,b}}`      | `a}`          |   ✓    |
| `file(1).txt` | `file(1).txt` |   ✓    |
| `{a}`         | `{a}`         |   ✓    |
| `src/a**b.ts` | `src/axyb.ts` |   ✓    |
| `\a`          | `a`           |   ✓    |
| `[a-]`        | `-`           |   ✓    |

And these do not compile:

| Pattern | Path |           Match?           |
| ------- | ---- | :------------------------: |
| `[a`    |      | error: `UnterminatedClass` |
| `{a,b`  |      | error: `UnterminatedBrace` |
| `[a-A]` |      |   error: `InvalidRange`    |
| `a\/b`  |      | error: `EscapedSeparator`  |
| `!`     |      |       error: `Empty`       |

## Errors in a list

If one pattern in a list does not compile, the whole list fails, and the error says which pattern, counting from 0:

- In JavaScript, the error keeps its `kind` and gains `index`. Its message starts with `pattern 1: `.
- In Rust, the error is `GlobError::InMember { index, error }`, and `err.root()` gives the error inside.

The `at` of such an error counts within that pattern.

```js
try {
  compileMatcher(["src/**", "[b"]);
} catch (err) {
  err.kind; // "UnterminatedClass"
  err.index; // 1
}
```

## Limits

| Limit         | Value        | Error                 |
| ------------- | ------------ | --------------------- |
| Pattern size  | 65,536 bytes | `TooLong`             |
| Brace nesting | 32 levels    | `BraceNestingTooDeep` |

Nothing else is limited. Every pattern within these two limits compiles, and the time and memory it takes grow in step with its length, however many braces it has. Patterns in a list do not share the limits.

- The size counts bytes of UTF-8, not characters, so an `é` counts as 2.
- The walkers check the size of a pattern as you wrote it, before they drop a leading `!` or `./`, and again as they read it, where a trailing `/` counts as `/**`.
- Nesting counts braces inside braces. `{a,{b,c}}` has 2 levels, and `{a,b}{c,d}` has 1. A `{` counts even when the brace is plain text, as in `{a}`.

## Walker errors

The walkers raise a `WalkError` of one of two kinds.

**`InvalidPattern`** comes before anything is read. A pattern that does not compile gives one, with the `GlobError` as its cause. So do these patterns, which the walkers refuse:

| Pattern             | Reason                                    |
| ------------------- | ----------------------------------------- |
| `/src/*.ts`         | cannot start with `/`                     |
| `../shared/*.ts`    | cannot go above `cwd`                     |
| `*/../a.ts`         | `..` must follow a name without wildcards |
| `ignore: ["!dist"]` | ignore entries cannot start with `!`      |

**`Io`** means something on the disk could not be read, such as a missing `cwd` or a folder you may not open. `path` names it. What the walk does next is in [Finding files](./walking.md#javascript-and-rust).

In JavaScript, a pattern that is not a string, an unknown option or an option of the wrong type throws a `TypeError` instead.
