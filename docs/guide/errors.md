# Errors and limits

A pattern is checked when you compile it. If something is wrong, you get an error that says what is wrong and, for most kinds, where. Once a pattern compiles, matching never fails.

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

In JavaScript, the error is a `GlobError`, `kind` names the problem, and `message` explains it in words: ``unterminated character class at byte 4: no `]` before a `/` or the end of the pattern``. In Rust, `GlobError` is an enum with one variant per kind, and `InMember` for a pattern in a list. It implements `std::error::Error`, so `?` works; it is `#[non_exhaustive]`, so a `match` on it needs a `_` arm.

A pattern or path that is not a string is a `TypeError` in JavaScript, not a `GlobError`, and so is a pattern that holds a lone surrogate (half of a UTF-16 pair).

## Error kinds

| Kind                  | When                                                                          | Example                    | Extra fields        |
| --------------------- | ----------------------------------------------------------------------------- | -------------------------- | ------------------- |
| `UnterminatedClass`   | a `[` has no `]` before the next `/` or the end                               | `src/[a-z.ts`, `[]`, `[/]` | `at`                |
| `UnterminatedBrace`   | a `{` has no `}`                                                              | `src/{a,b.ts`              | `at`                |
| `InvalidRange`        | a range in a class goes down                                                  | `[z-a]`                    | `at`, `low`, `high` |
| `EscapedSeparator`    | the pattern holds `\/`, which no file name can contain                        | `a\/b`                     | `at`                |
| `TrailingBackslash`   | the pattern ends in a single `\`                                              | `foo\`                     | –                   |
| `Empty`               | the pattern is empty, or holds nothing but `!`                                | `""`, `!`                  | –                   |
| `TooLong`             | the pattern is longer than 65,536 bytes                                       | `"a".repeat(65537)`        | `len`, `max`        |
| `BraceNestingTooDeep` | braces nest more than 32 deep                                                 | `{a,{a,{a,…}}}`            | `max`               |
| `EmptyPatternSet`     | a list of patterns is empty                                                   | `compileMatcher([])`       | –                   |
| `NegatedInUnion`      | Rust only: `Glob::union` got a negated pattern (an odd number of leading `!`) | `Glob::union(["!*.log"])`  | `index`, `pattern`  |

- `at` counts **bytes** of UTF-8, not JavaScript string positions. For `é/[a` it is `3`, because `é` is two bytes.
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

| Limit         | Value        | Error                 | Constant            |
| ------------- | ------------ | --------------------- | ------------------- |
| Pattern size  | 65,536 bytes | `TooLong`             | `MAX_PATTERN_LEN`   |
| Brace nesting | 32 levels    | `BraceNestingTooDeep` | `MAX_BRACE_NESTING` |

The constants are exported from `@globstar/core`, and from `globstar::error` in Rust.

Nothing else is limited. Every pattern within these two limits compiles, and the time and memory it takes grow in step with its length, however many braces it has. Patterns in a list do not share the limits.

- The size counts UTF-8 bytes: 32,768 `é` (65,536 bytes) compile; one more does not. The walkers count a pattern as you wrote it, before they drop a leading `!` or `./`.
- Nesting counts braces inside braces, including a `{` with no comma. Braces side by side do not nest.

## Walker errors

The walkers raise a `WalkError` of one of two kinds.

**`InvalidPattern`** comes before any folder is read. A pattern or an `ignore` entry that does not compile gives one, with the `GlobError` as its `cause` (in Rust, `source`). The walkers also refuse some patterns that compile; these have no `cause`:

| Pattern             | Reason                                    |
| ------------------- | ----------------------------------------- |
| `/src/*.ts`         | cannot start with `/`                     |
| `../shared/*.ts`    | cannot go above `cwd`                     |
| `*/../a.ts`         | `..` must follow a name without wildcards |
| `ignore: ["!dist"]` | ignore entries cannot start with `!`      |

**`Io`** means something on the disk could not be read: a `cwd` that is missing or not a folder, a folder you may not open, or a link whose target cannot be checked. `path` names it, and `cause` (in Rust, `source`) is the system's error.

In JavaScript, a pattern or an `ignore` entry that is not a string, or that holds a lone surrogate (half of a UTF-16 pair), is a `TypeError`, and so is an unknown option or a value of the wrong type. See [Finding files](./walking.md#errors) for when each error comes and what happens to the walk.

---

The full rules are in [GLOB_SPEC](https://github.com/shulaoda/globstar/blob/main/references/spec/GLOB_SPEC.md) §6.
