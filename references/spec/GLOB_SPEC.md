# GLOB_SPEC: The Glob Pattern Language

**Status.** This document defines the glob dialect of the `globstar` Rust crate and the `@globstar/core` JS package. It is normative: where code, tests or other documents disagree with it, they are wrong. A change that alters what this document gives for input it accepted before is released only in a new minor version (`0.2.0`, `0.3.0`, …).

**Conformance.** The executable form of this document is the corpus in `fixtures/corpus/`, which has one row per pattern, path and expected answer. The crate and the package both run every row. The rows that depend on the platform sit in two files, and each file runs on its own platform only. The rows of `fixtures/ecosystem/`, taken from the test suites of other libraries, run as well, except on Windows. A behavior is specified only where this document states it or a row pins it.

**Conventions.** Every sentence states what globstar does. The crate and the package behave alike unless one of them is named. Operations and options carry the crate's names (`is_match`, `match_dir`, `case_insensitive`), and the package has the same ones in its own spelling (`match`, `matchDir`, `caseInsensitive`). Paragraphs headed *Remark* and all examples are informative.

## Contents

1. [Scope](#1-scope)
2. [Model](#2-model)
3. [Options](#3-options)
4. [Lexical Rules](#4-lexical-rules)
5. [Grammar and Equivalences](#5-grammar-and-equivalences)
6. [Errors and Limits](#6-errors-and-limits)
7. [Literals, `?`, `*` and `/`](#7-literals---and-)
8. [Character Classes](#8-character-classes)
9. [The Globstar `**`](#9-the-globstar-)
10. [Braces](#10-braces)
11. [Negation](#11-negation)
12. [Dot Protection](#12-dot-protection)
13. [Case Folding](#13-case-folding)
14. [Matching a Path](#14-matching-a-path)
15. [Directory Matching](#15-directory-matching)
16. [Unions](#16-unions)
17. [Static Prefixes](#17-static-prefixes)
18. [Escaping a String](#18-escaping-a-string)
19. [Splitting off the Literal Head](#19-splitting-off-the-literal-head)

- [Appendix A: Differences from Other Tools](#appendix-a-differences-from-other-tools)
- [Appendix B: Glossary](#appendix-b-glossary)

## 1. Scope

The language in brief:

| Pattern                  | Matches                                                          | Section |
| ------------------------ | ---------------------------------------------------------------- | ------- |
| `*`                      | any run of characters inside one segment, the empty run included | §7.3    |
| `?`                      | one character inside a segment                                   | §7.2    |
| `[abc]`, `[a-z]`, `[!a]` | one character of a set, of a range, or outside a set             | §8      |
| `{a,b}`                  | `a` or `b`                                                       | §10     |
| `**` as a whole segment  | any number of segments                                           | §9      |
| `/`                      | one separator                                                    | §7.4    |
| `\x`                     | the character `x` itself                                         | §4.2    |
| `!` at the start         | every path the rest of the pattern does not match                | §11     |

Every other character matches itself.

### 1.1 In scope

- The pattern language shown above.
- Matching: the value of `is_match(P, path)` for every pattern `P` and every path (§2–§14).
- Directory matching: the operation `match_dir` and the meaning of its six results (§15).
- Unions: the disjunction of several patterns (§16).
- Static prefixes: the literal paths every match of a pattern starts with (§17).
- Two operations on pattern text: `escape`, the pattern for a string (§18), and `split_prefix`, a pattern cut at its literal head (§19).

Filesystem traversal is the subject of [WALKER_SPEC.md](./WALKER_SPEC.md).

### 1.2 Out of scope

The following are not part of the language. Where their syntax can occur in a pattern, its bytes are ordinary literals.

- Extglobs: `@(…)`, `?(…)`, `*(…)`, `+(…)` and `!(…)`. The bytes `(`, `)`, `@`, `+` and `|` are literal, and a `?` or `*`, before the `(` or inside, keeps its wildcard meaning. So `@(a|b)` matches only the path `@(a|b)`. Alternation is written with a brace (§10) and negation with the leading `!` (§11).
- POSIX character classes `[[:alpha:]]`, collating elements `[[.a.]]` and equivalence classes `[[=a=]]` (§8.7).
- Brace ranges `{1..10}` and `{a..z}`.
- Regular-expression features such as groups, backreferences and lookaround.
- Shell expansions `~` and `$VAR`.
- Full and language-specific case folding, such as `ß` to `ss`. Only simple folding is defined (§13).
- Rule lists in which a later rule cancels an earlier one, as in a `.gitignore` file. Selecting and ignoring by pattern lists belongs to a walker.

### 1.3 Compatibility

This document alone defines the dialect, and it follows no other tool. Appendix A lists where other tools differ, and `fixtures/ecosystem/` holds the differences measured on their own test suites.

## 2. Model

### 2.1 Bytes and characters

Patterns and paths are byte strings, and matching reads them as characters.

- A pattern is a Unicode string, read as its UTF-8 bytes. A JS string that holds a lone surrogate has no UTF-8 form and is not a pattern: the JS package rejects it with a `TypeError`.
- A path is any byte string. The Rust crate takes the bytes as they are. The JS package takes a string and reads it as UTF-8, with U+FFFD in place of each lone surrogate.
- A path is read from its first byte as a sequence of *characters*. Where the bytes at a position start with the UTF-8 encoding of a Unicode scalar value, that encoding is one character. Otherwise the byte at the position is a character of its own.
- A pattern is valid UTF-8, so each of its characters is one Unicode scalar value.
- Only ASCII characters have a meta meaning (§4.1). Every character outside ASCII is literal.
- Every construct takes whole characters, never a part of one (§14.3).

Every byte string reads as characters in exactly one way. A valid UTF-8 path, the only kind the JS package matches, reads as its Unicode scalar values. A byte that is a character of its own occurs only in a path that is not valid UTF-8, which only the Rust crate takes.

### 2.2 Separators

In a pattern, `/` is the only separator, on every platform. `\` is the escape (§4.2) and never a separator.

| Pattern        | Separator | Reading                                           |
| -------------- | --------- | ------------------------------------------------- |
| `src/main.rs`  | yes       | two segments                                      |
| `src\main.rs`  | no        | one segment, `srcmain.rs`, on every platform      |
| `src\\main.rs` | no        | one segment, `src\main.rs`, holding a literal `\` |

In a path, a separator is any byte of the set `Seps`. On Windows `Seps` holds `/` and `\`. On every other platform it holds `/` alone. No option changes it.

Wherever this document asks whether a path byte is a separator, it asks whether the byte is in `Seps`.

*Remark.* A caller that has native paths writes them with `/` before using them as patterns. `escape` gives the pattern for one path (§18).

### 2.3 Segments

A path is a sequence of segments joined by single separator bytes. A segment is a run of non-separator bytes, and it may be empty. So `a//b` has three segments, `a`, the empty segment and `b`, and `/a` begins with an empty segment.

- Position `i` of a path is a *segment start* when `i = 0` or the byte before it is a separator.
- A segment is *dot-led* when its first byte is `.`.

A pattern is read as segments in the same way, between its `/` bytes, and a `/` in a brace branch is a pattern separator like any other. `*`, `?` and a class take characters of one segment and never a separator. Only a pattern `/` and a globstar take one (§7.4, §9).

### 2.4 The language of a pattern

A pattern `P` denotes a set of paths, its *language* `L(P)`. Matching is membership:

```
is_match(P, path)  :=  path ∈ L(P)
```

So a match covers the whole path (§14.1). `L(P)` depends on the two options of §3 and is always read under the options in force.

The language is built from the parts of the pattern.

- The *constructs* are the literal character, `?`, `*` and `/` (§7), the class (§8), the globstar (§9) and the brace (§10). Each denotes a set of strings of characters.
- A sequence of constructs denotes the concatenation of their languages. A globstar and the `/` after it count as one part (§9.2).
- A leading `!` denotes the complement (§11).
- The *wildcards* are `?`, `*`, the globstar and a negated class: the constructs that take a character without naming it.

Two rules apply across the whole pattern. Dot protection restricts what the wildcards take at a segment start (§12). Case folding lets a letter match in any of its cases (§13).

The formal statements of this document use this notation.

- Σ is the set of characters (§2.1). Σ* is the set of finite strings of characters, Σ⁺ the set of non-empty ones, and ε the empty string. A path belongs to a language when its characters form one of its strings.
- `u · v` is the concatenation of `u` and `v`.
- `L(P) ⊆ Σ*` is the language of `P`, and `Seps ⊆ Σ` is the separator set (§2.2).

## 3. Options

Matching takes two options. They change `L(P)` and nothing else. Parsing does not depend on them, so a pattern compiles, or raises its error, alike under every setting.

| Option             | Default (matcher) | Default (walker) | Defined in |
| ------------------ | ----------------- | ---------------- | ---------- |
| `dot`              | `true`            | `false`          | §12        |
| `case_insensitive` | `false`           | `false`          | §13        |

### 3.1 `dot`

Whether a wildcard may take a `.` that starts a segment (§12).

| Setting       | `*.txt` on `.txt` | `**/*` on `a/.b` | To match a dotfile                              |
| ------------- | ----------------- | ---------------- | ----------------------------------------------- |
| `dot = false` | no match          | no match         | name the dot (`.*`, `[.]*`) or set `dot = true` |
| `dot = true`  | match             | match            |                                                 |

Under `dot = true`, `*` and `**` also match the names `.` and `..`, so `public/**` matches `public/../secret.txt`. A path is matched as the bytes given and is never resolved (§14.2).

*Remark.* A caller that matches paths from outside normalizes them first.

### 3.2 `case_insensitive`

Whether a character also matches its other cases (§13).

### 3.3 No other options

Every construct of the language is always in force. Brace expansion, the globstar, the escape and the leading `!` cannot be disabled. A literal brace is written `\{a,b\}`.

## 4. Lexical Rules

### 4.1 Meta bytes and scopes

The meta bytes are `* ? \ [ ] { } ,` anywhere, and `!` at the start of the pattern. Every other byte is literal. The meta bytes form three groups.

| Group       | Bytes       | Rule                                                                                     | Literal form                 |
| ----------- | ----------- | ---------------------------------------------------------------------------------------- | ---------------------------- |
| Always meta | `* ? \`     | `*` and `?` are wildcards (§7), and `\` is the escape (§4.2)                             | `\*`, `\?`, `\\`             |
| Scoped      | `[ ] { } ,` | `[` and `{` open a scope; `]`, `}` and `,` are meta only inside the scope they belong to | `\[`, `\]`, `\{`, `\}`, `\,` |
| Prefix      | `!`         | negates only in the leading run (§4.3); elsewhere literal                                | `\!`                         |

- `[` opens a class, which `]` closes (§8). A class left open is the error `UnterminatedClass` (§6.1).
- `{` opens a brace, whose branches `,` separates and which `}` closes (§10). A brace left open is the error `UnterminatedBrace`. A brace with a single branch is literal text (§10.4).
- `]`, `}` and `,` outside their scope are literal. `a]b` matches `a]b`, and `a,b` matches `a,b`. `{a,}}` is the brace `{a,}` followed by a literal `}`, and it matches `a}` and `}`.
- `/` is the separator (§2.2). It is not a meta byte and has no literal form (§4.2).
- `(`, `)`, `|`, `@` and `+` have no meaning, so `file(1).txt` is literal (§1.2).

Inside a class the characters have the roles of §8.3 instead. There `*`, `?`, `{`, `}` and `,` are plain members.

### 4.2 The escape `\`

`\` is the escape everywhere in a pattern, inside classes and braces too. Its meaning depends on the character after it.

| Next character          | Result                                                                   |
| ----------------------- | ------------------------------------------------------------------------ |
| `/`                     | the error `EscapedSeparator`; inside a class, `UnterminatedClass` (§8.2) |
| none: the pattern ends  | the error `TrailingBackslash`                                            |
| any other character `X` | the literal character `X`                                                |

`\X` is literal whether `X` is a meta byte or not: `\*` matches `*`, and `\a` is the same as `a`. `\\` is a literal `\`. On Windows that character is a separator in a path, so there `\\` matches nothing (§7.1).

*Remark.* No file name on any platform contains a `/`, so an escaped separator could never match. Reporting it is more useful than a pattern that matches nothing.

### 4.3 The leading `!`

A run of `!` bytes at the start of the pattern is read before anything else.

1. The run is counted. An odd count is one negation (§11), and an even count is none.
2. The *body* is the pattern from the first byte after the run. Every `!` in the body is literal.
3. A pattern with an empty body (`!`, `!!`) is the error `Empty` (§6.1).

The run belongs to the pattern as a whole. It is read before the braces are (§10.1), so `{!a,b}` holds no negation.

### 4.4 Scopes

A class or a brace is read from its opener to its own closer, by its own rules (§8.3, §10). The text around it plays no part.

- A brace may hold classes and braces. Each of them is read to its own closer before the outer brace reads on, so the outer brace does not see a closer that stands inside them.
- A class holds no scope. Every character in it is a member or has a class role, `{` and `[` included.

| Pattern  | Reading                                                                                      | Result              |
| -------- | -------------------------------------------------------------------------------------------- | ------------------- |
| `[{]}`   | the class holds `{` and closes at `]`; the `}` is literal                                    | matches `{}`        |
| `{[}]`   | the brace opens; the class takes `}` as a member and closes at `]`; no `}` is left           | `UnterminatedBrace` |
| `[}{]`   | the class holds `}` and `{`                                                                  | matches `}` or `{`  |
| `{a,[]}` | the brace opens; the class takes `]` as its first member (§8.5) and then `}`; no `]` follows | `UnterminatedClass` |
| `[(])`   | the class holds `(`; the `)` is literal                                                      | matches `()`        |

A pattern that looks balanced but whose scopes cross, such as `{[}]`, is an error and not literal text.

### 4.5 Length

A pattern longer than 65,536 bytes is the error `TooLong` (§6.1). The length is that of the whole pattern in UTF-8, the leading `!` run included.

## 5. Grammar and Equivalences

### 5.1 Grammar

```bnf
Pattern   ::= "!"* Body                     ; the parity of the "!" run decides (§4.3)
Body      ::= Sequence                      ; at least one character (§6.1, Empty)
Sequence  ::= Item*
Item      ::= Literal | Escaped | "/" | "?" | Star | Globstar | Class | Brace

Literal   ::= any character with no meta role where it stands (§4.1)
Escaped   ::= "\" Char                      ; the literal Char; Char is not "/" (§4.2)
Star      ::= "*"+                          ; every run of stars but a Globstar (§7.3)
Globstar  ::= "**"                          ; exactly two stars that own a segment (§9.1)

Class     ::= "[" ("!" | "^")? Member+ "]"  ; a "]" in first position is a Member (§8.5)
Member    ::= Bound "-" Bound | Bound       ; a range, or one character (§8.3)
Bound     ::= ClassChar | "\" Char          ; neither character is "/" (§8.2)
ClassChar ::= any character but "\" and "/"; "]" only in first position

Brace     ::= "{" Sequence ("," Sequence)+ "}"
                                            ; a branch may be empty (§10.3);
                                            ; "{…}" with no "," is literal (§10.4)
```

A class is read from left to right. A `Member` is a range whenever a `-` and a second `Bound` follow its first `Bound`.

### 5.2 Equivalences

Each spelling on the left reads as the construct on the right. The table adds no rule: it gathers the rules it cites.

| Spelling                                                     | Reads as                   | Rule  |
| ------------------------------------------------------------ | -------------------------- | ----- |
| a run of three or more stars, `***`                          | `*`                        | §7.3  |
| a `**` that does not own a segment: `a**b`, `a/**b`, `a**/b` | `*`: `a*b`, `a/*b`, `a*/b` | §9.1  |
| globstars in a row: `**/**/`, `**/**`                        | one globstar: `**/`, `**`  | §9.6  |
| a brace with no comma, `{a}`                                 | the literal bytes `{a}`    | §10.4 |
| `\X` where `X` is not a meta byte                            | `X`                        | §4.2  |
| `[a-]`, `[-a]`                                               | `a` or `-`                 | §8.3  |

Beside a brace, whether a `**` owns a segment is judged on each expansion (§10.5).

## 6. Errors and Limits

### 6.1 Compile-time errors

Compilation rejects exactly the inputs below. A pattern either compiles or raises one of these errors.

| Error                 | Example                   | Rule                                                           |
| --------------------- | ------------------------- | -------------------------------------------------------------- |
| `Empty`               | `""`, `!`, `!!`           | no body to match or to negate (§4.3)                           |
| `TooLong`             | a pattern of 65,537 bytes | §4.5                                                           |
| `UnterminatedClass`   | `[abc`, `[]`, `[a/b]`     | a `[` with no closing `]` before its segment ends (§8.2, §8.5) |
| `UnterminatedBrace`   | `{a,b`                    | a `{` with no closing `}` (§4.1)                               |
| `TrailingBackslash`   | `foo\`                    | a `\` with no character after it (§4.2)                        |
| `EscapedSeparator`    | `a\/b`                    | §4.2                                                           |
| `InvalidRange`        | `[z-a]`                   | a range whose end is below its start (§8.1)                    |
| `BraceNestingTooDeep` | 33 nested `{`             | §6.2                                                           |
| `EmptyPatternSet`     | a union of no patterns    | §16.1                                                          |
| `NegatedInUnion`      | a union member `!b`       | a union takes no negated member (§16.1)                        |

A stray `]`, `}`, `(` or `)` is not an error but a literal byte (§4.1). The spellings of §5.2 are not errors either.

### 6.2 Limits

Two limits guard resources. They are not rules of the language: a pattern within them means what §7–§13 say, and a pattern beyond them is refused.

- Length: 65,536 bytes (§4.5).
- Nesting: braces nest at most 32 deep, and a 33rd level is the error `BraceNestingTooDeep`. Every `{` counts as it opens, also one whose brace turns out to be literal (§10.4). Braces side by side do not nest.

Nothing else is bounded, and every pattern within the two limits compiles. The number of branches, a product such as `{a,b}{c,d}…`, braces beside a `**` and branches that cross a `/` make no difference. Compile time and memory stay within a bound set by the length of the pattern, whatever the number of its expansions.

### 6.3 Reporting

An error names its kind as in §6.1. Some kinds carry data as well:

| Error                                    | Carries                                                       |
| ---------------------------------------- | ------------------------------------------------------------- |
| `UnterminatedClass`, `UnterminatedBrace` | the offset of the `[` or `{`                                  |
| `EscapedSeparator`                       | the offset of the `\`                                         |
| `InvalidRange`                           | the offset of the first byte of the range, and its two bounds |
| `TooLong`                                | the length of the pattern and the limit                       |
| `BraceNestingTooDeep`                    | the limit                                                     |

An offset counts bytes of the UTF-8 pattern from its first byte, the leading `!` run included. The JS package counts UTF-16 code units of the pattern string instead, so that an offset indexes the string it was given. For `é/[a` the offset is 3 in the Rust crate and 2 in the JS package.

A pattern with more than one fault raises one error:

1. `TooLong`, when the pattern is too long.
2. Otherwise `Empty`, when the body is empty.
3. Otherwise the first fault met as the body is read from left to right. An unterminated class is met where its segment ends, and an unterminated brace where the pattern ends. So `{a,[z-a]` is `InvalidRange`, and `{a,[b` is `UnterminatedClass`. Of several braces left open, the innermost is reported.

A union compiles its members in the order given, and the first error ends the compilation (§16.1). The error states the position of the member in the list, counted from 0 over every member given, and an offset counts within that member. In the Rust crate a member's compile error lies inside an `InMember` error that holds the position, and `NegatedInUnion` holds it itself. In the JS package the error itself holds it.

## 7. Literals, `?`, `*` and `/`

### 7.1 Literal

A literal character matches that character, once. Under `case_insensitive` it also matches its other cases (§13).

A literal that is a separator of the platform matches nothing, because only a pattern `/` (§7.4) and a globstar (§9) take a separator. The one such character is `\` on Windows (§2.2).

### 7.2 `?`

`?` matches exactly one character that is not in `Seps`, whatever its length in bytes (§14.3). It does not match the empty string.

### 7.3 `*`

`*` matches zero or more characters that are not in `Seps`.

- It matches the empty string: `foo*bar` matches `foobar`.
- It never crosses a separator: `src/*` does not match `src/a/b`.
- A run of stars is one `*`, whatever its length: `a***b` is `a*b`. The one exception is a run of exactly two stars that owns a segment, which is a globstar (§9.1).

### 7.4 `/`

A pattern `/` takes exactly one separator byte of the path.

- `a/b` does not match `a//b`, and the pattern `a//b` requires two separators.
- A `/` at the end counts like any other: `a/` matches `a/` and not `a`.

A run of separators is accepted only where a globstar takes it (§9.5).

## 8. Character Classes

A class is one construct. It takes one character, chosen from a set.

### 8.1 Forms

| Form       | Matches                                        |
| ---------- | ---------------------------------------------- |
| `[abc]`    | `a`, `b` or `c`                                |
| `[a-z]`    | any character from `a` to `z`, both included   |
| `[abc0-9]` | a listed character or a character of the range |
| `[!abc]`   | any character but `a`, `b` and `c`             |
| `[^abc]`   | the same as `[!abc]`                           |

A range orders characters by code point. A range whose end is below its start, such as `[z-a]`, is the error `InvalidRange` (§6.1). The check compares the characters as written under every option (§13).

### 8.2 A class is segment-local

A class closes inside the segment that holds it. A `/` met before the closing `]` ends the segment, and the pattern is the error `UnterminatedClass`. This holds for a `/` written plainly (`[/]`, `[a/b]`, `[^/]`) and for an escaped one (`[\/]`).

A class never matches a separator of a path, whether it is negated or not. `[^abc]` does not match `/`, and neither does a range that spans `/`, such as `[.-0]`.

On Windows the same holds for `\` (§2.2): `[^abc]` does not match `\`, and `[\\]` matches nothing. On other platforms `\` is an ordinary character, and `[\\]` matches it.

### 8.3 Characters inside a class

A class is read from left to right. Each character in it has one of these roles.

| Character           | Role                            | Where                                                               |
| ------------------- | ------------------------------- | ------------------------------------------------------------------- |
| `]`                 | closes the class                | anywhere but the first position (§8.5)                              |
| `!`, `^`            | negates the class               | directly after `[`                                                  |
| `-`                 | joins the two bounds of a range | after one bound and before another                                  |
| `\`                 | escape                          | anywhere: the next character is a member as written (§4.2)          |
| `/`                 | not allowed                     | anywhere (§8.2)                                                     |
| any other character | member                          | `*`, `?`, `{`, `}`, `,`, `(`, `)`, `@` and `+` have no meaning here |

A *bound* is one character of the class, plain or escaped. A member of the class is one bound, or a range of two bounds joined by `-`. A `-` that does not stand between two bounds is a bound itself: first in the class, last in it, or right after a range.

| Pattern            | Matches                | Rule                                 |
| ------------------ | ---------------------- | ------------------------------------ |
| `[?*!(]`           | `?`, `*`, `!` or `(`   | meta bytes are plain members         |
| `[a\-z]`           | `a`, `-` or `z`        | an escaped `-` joins nothing         |
| `[\a-c]`, `[a-\c]` | `a` to `c`             | a bound may be escaped               |
| `[-ab]`, `[ab-]`   | `a`, `b` or `-`        | a `-` first or last is a bound       |
| `[a-c-e]`          | `a` to `c`, `-` or `e` | a `-` right after a range is a bound |
| `[\!ab]`           | `!`, `a` or `b`        | an escaped `!` does not negate       |
| `[\]]`             | `]`                    | an escaped `]` does not close        |
| `[\]`              | `UnterminatedClass`    | the escape takes the only `]`        |
| `[a\`              | `TrailingBackslash`    | the pattern ends inside the escape   |

### 8.4 Negated classes and `dot`

A negated class is a wildcard (§2.4), so dot protection applies to it (§12). Under `dot = false`, `[!a]` does not match the path `.`, and under `dot = true` it does.

A positive class that holds `.`, such as `[.]` or `[.a]`, matches a leading `.` under either setting, because it names the dot.

### 8.5 The first `]`

A `]` directly after `[`, `[!` or `[^` is a member, not the closer.

- `[]]` matches `]`, `[!]]` matches any character but `]`, and `[]-]` matches `]` or `-`.
- A first `]` can start a range. `[]-a]` is the range from `]` to `a`, which also holds `^`, `_` and `` ` ``.
- `[]`, `[!]` and `[^]` are `UnterminatedClass`: the `]` is a member, and no closer follows.

### 8.6 A class takes one character

A class matches one character (§2.1), whatever its length in bytes. A character outside ASCII is a member like any other, and a range compares code points.

| Pattern    | Path | Match |
| ---------- | ---- | ----- |
| `[é]`      | `é`  | yes   |
| `[一-龥]`  | `汉` | yes   |
| `[!a]`     | `汉` | yes   |
| `[!a][!a]` | `汉` | no    |

A byte of a path that is a character of its own (§2.1) is never a member, so a positive class does not take it, and a negated class does.

### 8.7 POSIX classes

`[[:alpha:]]` is the class `[[:alpha:]` followed by a literal `]`. The class lists `[`, `:`, `a`, `l`, `p` and `h`. The pattern matches `a]`, and never a letter alone (§1.2).

## 9. The Globstar `**`

`**` is the only wildcard that takes a separator.

### 9.1 A globstar owns a segment

A `**` is a *globstar* when it stands alone in its segment: before it comes a `/` or the start of the body, and after it a `/` or the end of the pattern. Any other `**` is a star (§7.3).

| Pattern       | Globstar | Reads as |
| ------------- | -------- | -------- |
| `src/**/*.ts` | yes      |          |
| `**/*.ts`     | yes      |          |
| `**`          | yes      |          |
| `src/**`      | yes      |          |
| `a**b`        | no       | `a*b`    |
| `a/**b`       | no       | `a/*b`   |
| `a**/b`       | no       | `a*/b`   |

A `**` in or beside a brace is judged the same way on each expansion of the pattern (§10.5).

### 9.2 Language

A globstar that ends the pattern matches any string, separators and the empty string included. A globstar followed by `/` forms one unit with that `/`. The unit matches zero or more whole segments, each with the separator after it.

```
L(**)   = Σ*
L(**/)  = { w ∈ Σ* : w = ε or w ends in a separator }
```

A `/` before a globstar is an ordinary separator (§7.4). So:

```
L(a/**)    = { "a/" · w : w ∈ Σ* }                               ; a/, a/x, a/x/y, …; not a
L(**/b)    = { w · "b" : w = ε or w ends in a separator }        ; b, x/b, x/y/b, …; not xb
L(a/**/b)  = { "a/" · w · "b" : w = ε or w ends in a separator } ; a/b, a/x/b, a/x/y/b, …
```

Under `dot = false` a globstar takes no dot-led segment (§12).

### 9.3 `a/**` and the forms of `a`

`a/**` requires the `a/`, so it does not match `a` itself.

| Path    | `is_match` | Reason                              |
| ------- | ---------- | ----------------------------------- |
| `a`     | false      | the `/` after `a` is missing        |
| `a/`    | true       | the globstar takes the empty string |
| `a/b`   | true       |                                     |
| `a/b/c` | true       |                                     |

As a set of strings, a directory together with everything below it is `{a,a/**}`. As a directory, `a` already matches `a/**` (§15.2), and §15.3 gives the `match_dir` results for the forms of `a`.

### 9.4 A leading `**/`

A pattern that begins with `**/X` means "`X` at any depth". The `**/` takes nothing, or any string that ends in a separator (§9.2), so it accepts every form of root before `X`:

- relative paths: `foo`, `a/foo`;
- absolute paths: `/foo`, `/a/foo`;
- UNC paths: `//server/share/foo`;
- drive paths: `C:/a/foo`, where `C:` is an ordinary segment.

A pattern that begins with `/**/X` requires the leading `/`.

| Pattern | `/` | `/b` | `a/b` | `b` |
| ------- | --- | ---- | ----- | --- |
| `**`    | yes | yes  | yes   | yes |
| `**/`   | yes | no   | no    | no  |
| `**/b`  | no  | yes  | yes   | yes |
| `/**/b` | no  | yes  | no    | no  |

### 9.5 Lenient separators at a globstar

A pattern `/` takes exactly one separator byte (§7.4), so outside a globstar the path has as many separators as the pattern writes. A globstar takes any byte string, a run of separators included (§9.2). A run of separators in a path is therefore accepted where a globstar can take it, and nowhere else:

- inside a pattern: `a/**/b` matches `a//b` and `a/x//y/b`;
- at the start: `**/foo` matches `/foo` and `//server/share/foo` (§9.4).

`a/b` does not match `a//b`. Neither does `**/a/b`, whose globstar ends before the `a`.

### 9.6 Consecutive and independent globstars

Globstars in a row are one: `**/**/` is `**/`, and `**/**` is `**`. The language is the same either way.

Globstars that stand apart are independent, also in different branches of a brace. In `{src/**,lib/**}` neither is merged with or bound to the other.

## 10. Braces

A brace `{A,B,…}` lists alternatives, its *branches*. The pattern matches a path when it matches with one of the branches in the place of the brace.

### 10.1 The expansion equation

For any text `pre` and `post` around a brace with the branches `A`, `B`, …:

```
L( pre{A,B,…}post ) = L( pre A post ) ∪ L( pre B post ) ∪ …
```

Choosing one branch in every brace gives an *expansion* of the pattern. An expansion holds no brace, and the pattern denotes the union of its expansions. Each expansion is read as a pattern of its own, under every rule of this document. A construct in or beside a brace is therefore judged on each expansion, with the neighbors it has there (§10.5).

Three points fix how the equation applies:

1. The leading `!` is read before the braces (§4.3). The body `{!a,b}` expands to `!a` and `b`, and the `!` of `!a` is literal.
2. An expansion may be empty (§10.3). The error `Empty` applies only to the pattern as written (§6.1).
3. An expansion joins constructs, not bytes. What a branch holds does not fuse with what stands beside it: two `*` that an expansion brings together are a run of stars, which is one `*` (§7.3), and never a `**`. So `*{,a}*` does not match `a/b`.

### 10.2 Forms

| Form          | Meaning                                                |
| ------------- | ------------------------------------------------------ |
| `{a,b,c}`     | `a`, `b` or `c`                                        |
| `{a*b,c?}`    | a branch may hold any construct                        |
| `{src/a,lib}` | a branch may hold a `/`                                |
| `{a,{b,c}}`   | braces nest: `a`, `b` or `c`                           |
| `{a,b}{c,d}`  | braces side by side multiply: `ac`, `ad`, `bc` or `bd` |

### 10.3 Empty branches

A branch may be empty, and it then stands for the empty string. `{a,}` matches `a` or the empty string, and `file{,_bak}` matches `file` or `file_bak`. A pattern such as `{,}` matches the empty path alone.

### 10.4 Single-branch braces

A brace needs at least two branches. `{a}`, with no comma, is not a brace: it is the three literal bytes `{a}`, and `{}` is the two bytes `{}`.

What stands between such a `{` and `}` keeps its own meaning.

- A wildcard stays a wildcard: `{*}` matches `{a}`.
- A `/` stays a separator: `x{a/b}y` is the two segments `x{a` and `b}y`, exactly as `x\{a/b\}y` is.
- A `**` is judged as anywhere else (§9.1), and the `{` or `}` beside it is a plain byte, not a segment boundary. So `{**}` is `{*}`, which matches `{a}` and not `{a/b}`, and `{a/**}` is `{a/*}`. A `**` with a `/` on both sides stays a globstar: `{a/**/b}` matches `{a/x/y/b}`.

### 10.5 Braces with other constructs

Each rule here applies the equation of §10.1. A construct is judged on the expansion it stands in.

**The globstar.** Whether a `**` owns a segment (§9.1) is judged on each expansion, by what stands next to the `**` there. A brace therefore gives a `**` no power it lacks outside a brace and takes away none it has. The same `**` can be a globstar in one expansion and a star in another.

| Pattern      | Expansions       | Remark                                           |
| ------------ | ---------------- | ------------------------------------------------ |
| `a{**,x}b`   | `a*b` ∪ `axb`    | a star: its neighbors are `a` and `b`            |
| `{**,x}/b`   | `**/b` ∪ `x/b`   | a globstar: matches `b`                          |
| `{a/**,x}c`  | `a/*c` ∪ `xc`    | a star                                           |
| `a/{**/x,y}` | `a/**/x` ∪ `a/y` | a globstar: matches `a//x` (§9.5)                |
| `**{/a,b}`   | `**/a` ∪ `*b`    | a globstar in one expansion, a star in the other |
| `{a/,b}**`   | `a/**` ∪ `b*`    | the same                                         |
| `{a,}**`     | `a*` ∪ `**`      | the empty branch leaves the `**` alone           |

A globstar has all of its properties in its expansion:

- It takes a run of separators (§9.5). `x{/,y}{**,a}/z` has the expansion `x/**/z` and matches `x//z`, and `{a,/**}/{**/x,b}` matches `a//x`.
- A leading `**/` accepts every root (§9.4). In `{**/a,README}` only the expansion `**/a` begins with `**/`, so the pattern matches `/a` and not `/README`.

**Classes.** A branch may hold a class, as in `{[ab],c}`. Each scope is read to its own closer (§4.4).

**Dot protection.** A segment start is judged on the expansion it stands in (§12).

## 11. Negation

### 11.1 Parity

A leading run of `!` (§4.3) negates the whole pattern when its count is odd. `!P` matches exactly the paths that `P` does not match:

```
L(!P) = Σ* \ L(P)
```

An even count cancels out: `!!foo` is `foo`, and `!!!foo` is `!foo`.

### 11.2 Whole-pattern only

Only a whole pattern can be negated. There is no negation of a segment or of a part of one, and a `!` outside the leading run is literal (§4.3). `!(foo)` is the negation of the literal body `(foo)`, and it matches every path but `(foo)`.

### 11.3 A literal leading `!`

A name that starts with `!` is matched with an escape. `\!foo` matches `!foo`, and so does `[\!]foo`. `[!]foo` does not: its `]` is a member (§8.5), and the class is unterminated.

### 11.4 Options

The options apply to the body, and the complement is taken of the result (§2.4).

- Under `dot = false`, `!*.txt` matches `.txt`, because `*.txt` does not.
- Under `case_insensitive`, `!*.TXT` does not match `a.txt`, because `*.TXT` does.

No option disables the leading `!` (§3.3). §15.4 states what a negated pattern answers to `match_dir`, §16.1 how a union treats a negated member, and §17 what its static prefix is.

## 12. Dot Protection

Dot protection keeps the wildcards away from dot-led names. It is in force under `dot = false` (§3.1).

A position of a path is *dot-protected* when it is a segment start (§2.3) and holds a `.`. At a protected position:

- a literal `.` takes the dot, and so does a positive class that holds `.`, whether it lists it (`[.]`) or spans it with a range (`[,-.]`);
- `?` and a negated class do not take it;
- `*` matches nothing, not even the empty string, so `*.txt` does not match `.txt` and `*.*` does not match `.a`;
- a globstar does not take it, so `**` matches neither `a/.b` nor `.a/b` (§9.2).

So a dot-led segment of a path matches only a pattern segment that begins by naming the dot. A globstar that takes nothing does not stand in the way: `**/.b` matches `.b` and `a/.b`.

A brace is judged on each expansion (§10.1). `{*,.}a` matches `.a` through its expansion `.a`, and `*{.a,b}` does not match `.a`.

Under `dot = true` no position is protected. The wildcards take a leading `.` like any character, also in the names `.` and `..` (§3.1).

## 13. Case Folding

Under `case_insensitive` (§3.2), a character of the pattern also matches its other cases. Two characters are cases of each other when the simple case folding of Unicode 16.0.0 maps them to the same character, and both are ASCII or both lie past it. Simple case folding maps one character to one character, the same in every language.

- A literal letter matches each of its cases: `*.ts` matches `MAIN.TS`, `café.txt` matches `CAFÉ.txt`, and `σ` matches `Σ` and `ς`.
- A class takes a character when it holds the character or one of its cases: `[A-Z]` matches `a`, and `[à-ÿ]` matches `É`. A negated class takes a character only when it holds none of them: `[!a]` does not match `A`.
- A character without other cases, such as a digit or `中`, matches as it does without the option.

Folding never changes the number of characters. `ß` matches `ẞ` and not `ss`, so `straße` does not match `STRASSE`. Keeping ASCII apart leaves out two pairs that Unicode folds together: the Kelvin sign `K` (U+212A) and `k`, and the long s `ſ` (U+017F) and `s`. `K` and `ſ` each match only themselves.

Case folding is a rule of matching, not of syntax. Parsing does not depend on the option (§3), so every validity check compares characters as written. `[a-A]` is `InvalidRange` under `case_insensitive` too, and an error describes the pattern as written.

*Remark.* Folding does not normalize. A letter with an accent can be one character or two (§14.3), and the two spellings match only after the caller normalizes pattern and path, for instance to NFC.

## 14. Matching a Path

### 14.1 Whole-path matching

A match covers the whole path (§2.4). No part of a path is matched alone, and no pattern is extended on either side: `foo` matches the path `foo`, and not `a/foo`, `foo/a` or `foo/`. A name at any depth is written `**/foo` (§9.4).

### 14.2 Separators on the path side

The matcher recognizes the bytes of `Seps` in a path (§2.2) and leaves the path as it is. Each pattern `/` takes exactly one separator byte (§7.4), and only a globstar takes a run of them (§9.5). The matcher does not:

1. rewrite `\` to `/`: a separator byte is recognized, never replaced;
2. merge `//` in a pattern: each `/` takes its own separator;
3. merge `//` in a path: only a globstar takes a run;
4. resolve `.` or `..`: they are matched as written;
5. resolve symbolic links: that is a walker's task.

### 14.3 Characters, not bytes

`?` and a class take one character (§2.1), whatever its length in bytes. `*` and a globstar take whole characters too, so no construct ends inside a character.

| Pattern   | Path                     | Match |
| --------- | ------------------------ | ----- |
| `?.txt`   | `汉.txt`                 | yes   |
| `???.txt` | `汉.txt`                 | no    |
| `?.txt`   | `😀.txt`                 | yes   |
| `*??`     | `汉`                     | no    |
| `a?b`     | the bytes `a`, 0xFF, `b` | yes   |
| `a[!x]b`  | the bytes `a`, 0xFF, `b` | yes   |

- A character is one code point, which is not always what a reader sees as one letter. `é` written as `e` and U+0301 is two characters.
- Case folding pairs characters, not bytes: `ß` (two bytes) and `ẞ` (three bytes) are cases of each other (§13).

### 14.4 Platforms

The same pattern and path can match on one platform and not on another, because `Seps` differs (§2.2). On Windows:

- a path may use `\` as a separator, so `a/b` matches `a\b`;
- a literal `\` in a pattern, written `\\`, matches nothing (§7.1);
- no class matches `\` (§8.2).

*Remark.* A caller who needs the same answer on every platform writes paths with `/` first.

## 15. Directory Matching

### 15.1 Definition

For a pattern `P` and the path `d` of a directory, `match_dir(P, d)` answers three questions and returns one of six results.

| Question                     | Name                | Meaning                                      |
| ---------------------------- | ------------------- | -------------------------------------------- |
| does the directory match?    | `matches`           | `d ∈ L(P)`, or `P` names `d · "/"` (§15.2)   |
| may something below match?   | `may_match_below`   | some path below `d` may be in `L(P)` (§15.2) |
| does everything below match? | `matches_all_below` | every path below `d` is in `L(P)` (§15.5)    |

The third implies the second.

| Result               | `matches` | `may_match_below` | `matches_all_below` |
| -------------------- | --------- | ----------------- | ------------------- |
| `Match`              | true      | false             | false               |
| `Pruned`             | false     | false             | false               |
| `Descend`            | false     | true              | false               |
| `DescendAndMatch`    | true      | true              | false               |
| `DescendAll`         | false     | true              | true                |
| `DescendAllAndMatch` | true      | true              | true                |

`DescendAll` and `DescendAllAndMatch` are the *covering results*: they state that every path below `d` matches.

`d` is the path of the directory, without trailing separators (§15.3). A directory has two spellings, `d` and `d · "/"`, and `matches` speaks of the directory: `src`, `src/` and `src/**` match the directory `src`, and `src/*` does not.

*Remark.* `src/*` matches the string `src/`, since `*` matches the empty string (§7.3), yet it stands for what is inside `src`. A written trailing `/` and a globstar that takes no segment stand for the directory itself, as node-glob and Node's `fs.glob` read them when they return directories. So `matches` can differ from `is_match(P, d)`: `src/**` matches the directory `src` and not the string `src`.

The names of the results read from the side of the pattern. Each use reads the three facts its own way:

- Selecting files: descend into `d` while `may_match_below` holds.
- Selecting directories: the same, and take `d` when it matches.
- Excluding files: skip `d` whole once `matches_all_below` holds. Once `may_match_below` is false, no test below `d` is needed. The walker reads its ignore set this way (WALKER_SPEC §3.2).
- Ignoring paths, where an ignored directory hides what is inside it, as in a `.gitignore`: as for excluding files, and skip `d` whole when it matches.

### 15.2 Semantics

```
below(d)         :=  Σ⁺                               if d = ""   (the root of a walk)
                     { d · "/" · w : w ∈ Σ⁺ }         otherwise

matches(P, d)    :=  d ∈ L(P), or d ≠ "" and P names d · "/"
may_below(P, d)  :=  some path of below(d) is in L(P)
all_below(P, d)  :=  see §15.5
```

`P` names `d · "/"` when it matches that string with the empty name after the last `/` taken in one of two ways:

- the pattern ends right after a written `/`: `src/`, `src/**/`, `*/`;
- a globstar that owns a segment takes no segment there: `src/**`, `**/node_modules/**`.

A segment written with stars alone does not take that empty name, so `src/*` and `src/**/*` do not name `src/`. A brace is read through its expansions (§10.1): `src/{,a}` holds `src/` and names it, while `src/{*,a}` does not. A negated pattern matches the directories that its body does not (§15.4).

The rule reads how the pattern is written, not only its language. `src/*` and `{src/,src/?*}` match the same strings, and only the second names `src/`.

`d · "/"` is not below `d`: it is the other spelling of `d` (§15.1). So `match_dir("src/", "src")` is `Match`. `match_dir("src/*/", "src")` is `Descend`, because `src/a/` is below `src`.

`matches` is exact. The two flags about "below" are guarantees in one direction:

- `may_match_below = false` guarantees that no path of `below(d)` matches. It is never reported while `may_below(P, d)` holds. `true` can be conservative, and at the root (`d = ""`) it is `true` for every pattern.
- `matches_all_below = true` guarantees that every path named in §15.5 matches. It is never reported unless `all_below(P, d)` holds. `false` can be conservative (§15.5).

The two flags read "below" differently, each in the way that keeps its guarantee safe. `may_match_below` speaks of every string in `below(d)`, empty segments included. `matches_all_below` speaks only of the paths that continue `d` with non-empty segments, which are the paths of the entries inside a directory (§15.5).

### 15.3 The query path

`d` is taken as the bytes given, with one change: trailing separators are removed, since they spell the same directory (§15.1).

- `match_dir(P, "src/")` is `match_dir(P, "src")`. On Windows a trailing `\` is removed as well (§14.4). A drive `C:/` is the segment `C:`.
- The root of a walk is passed as `""`. There `may_match_below` is `true` for every pattern (§15.2), and a covering result speaks of the paths of §15.5, which begin with a non-empty segment. The root of the filesystem has no form of its own: at `""`, `{?*,?*/**}` is `DescendAll` under `dot = true`, yet `/a` does not match it.
- A path of separators alone keeps its first, so `/` and `//` are both `/`, never `""`. It asks about the paths that start with `//`: `match_dir("/p/**", "/")` is `Pruned`.
- Nothing else is changed. A `//` inside `d`, a `.` and a `..` stay as written (§14.2).

The forms of `a` against `a/**`, under `dot = false`:

| Directory | `match_dir("a/**", d)` | Reason                                                        |
| --------- | ---------------------- | ------------------------------------------------------------- |
| `a`       | `DescendAndMatch`      | the globstar takes no segment after `a/` (§15.2); `a/x` may   |
| `a/`      | `DescendAndMatch`      | the directory `a`                                             |
| `a/b`     | `DescendAndMatch`      |                                                               |

Under `dot = true` every path below matches, and the three results are `DescendAllAndMatch` (§15.5).

### 15.4 Negated patterns

A negated pattern `!P` answers from the answer of `P` at `d`:

- `matches` is the opposite of the one of `P`, and exact (§15.2). So `!src/**` does not match the directory `src`, though it matches the string `src`.
- `may_match_below` is always `true`.
- `matches_all_below` is the opposite of `may_match_below` of `P`. Where no path of `below(d)` matches `P`, every path below `d` matches `!P`.

The other flag cannot be turned around the same way. `matches_all_below` of `P` speaks only of the paths with non-empty segments (§15.5), and `may_match_below` of `!P` of every string in `below(d)`. `src/{?*,?*/**}` is `DescendAll` at `src`, yet `src//x` does not match it, so `!src/{?*,?*/**}` matches a string below `src`.

The rows use `dot = true`:

| Pattern           | Directory | Result               | Reason                                                            |
| ----------------- | --------- | -------------------- | ----------------------------------------------------------------- |
| `!**/*.ts`        | `src`     | `DescendAndMatch`    | `src/a.js` matches, `src/a.ts` does not                           |
| `!dist/**`        | `src`     | `DescendAllAndMatch` | every path below `src` matches                                    |
| `!a`              | `a`       | `DescendAll`         | `a` does not match, every path below does                         |
| `!src/{?*,?*/**}` | `src`     | `DescendAndMatch`    | `src//x` matches                                                  |
| `!src/**`         | `src`     | `Descend`            | nothing below matches, which the answer of `src/**` does not show |
| `!src/`           | `src`     | `DescendAll`         | `src/` names `src`, and nothing below matches it                  |

Under `dot = false` the results are the same. `!dist/**` still covers `src`, since the dot-led names that `dist/**` leaves out are names that `!dist/**` matches.

### 15.5 All-below

**Definition.** The flag speaks of the files and directories inside `d`: the paths that continue `d` with one or more non-empty segments.

```
all_below(P, d)  :=  for every s in R:  (d = "" ? s : d · "/" · s) ∈ L(P)
R                :=  seg ( "/" seg )*        ; one or more segments
seg              :=  one or more non-separator characters
```

Whether `d` itself matches plays no part.

*Remark.* A pattern that excludes files says nothing about a directory by matching it. `**/*.log` matches a directory named `foo.log` and not the file `foo.log/a.js` inside it. A consumer that skips a whole directory, such as a watcher applying an exclude list, needs to know that nothing below it escapes the pattern. That is what this flag states.

**Guarantee.** The flag is set only when `all_below(P, d)` holds (§15.2). A consumer that skips a directory only on `matches_all_below` therefore never hides a path the pattern does not match. Where the property is not proven within a fixed amount of work, the flag stays unset.

**Precision.** Under `dot = false` a pattern without a leading `!` never sets the flag: `**` does not match `d/.cache`, so no subtree is covered.

Under `dot = true` the flag is set when the ways in which `d` can match the start of the pattern, taken together, accept every path below through wildcards alone. `{a/*,a/*/**}` is `DescendAll` at `a`: one branch takes the paths of one segment, the other the longer ones. The wildcards count as follows:

- a `**` accepts any number of segments;
- a construct inside one segment counts when its wildcards alone take every non-empty name. `*`, `?*` and `{?,??*}` do. `?`, `*.js` and a class do not.

Each construct is judged by itself. A subtree that only several constructs cover together may therefore get no covering result:

- Coverage through classes: `/p/dist/**/{a*,[!a]*}` takes every name, as one that starts with `a` or one that does not. It receives `Descend` at `/p/dist`.
- Coverage by length across branches: `{**/?,**/??*}` takes every name, as a name of one character or a longer one. It receives `DescendAndMatch` at `a`, while `**/{?,??*}`, which is one construct, receives `DescendAllAndMatch` there.

A union is judged as the brace of its members, so `["**/?", "**/??*"]` receives `DescendAndMatch` at `a` too.

**Examples.** All rows use `dot = true` unless marked.

| Pattern                      | Directory             | Result               | A path below that escapes |
| ---------------------------- | --------------------- | -------------------- | ------------------------- |
| `/p/dist/**`                 | `/p/dist`             | `DescendAllAndMatch` | none                      |
| `**/node_modules/**`         | `/p/node_modules`     | `DescendAllAndMatch` | none                      |
| `**/node_modules/**`         | `/p/node_modules/pkg` | `DescendAllAndMatch` | none                      |
| `**`                         | `/p/a`                | `DescendAllAndMatch` | none                      |
| `/p/dist/**/*`               | `/p/dist`             | `DescendAll`         | none                      |
| `/p/dist/**/{a,*}`           | `/p/dist`             | `DescendAll`         | none                      |
| `{/p/dist/*,/p/dist/*/**}`   | `/p/dist`             | `DescendAll`         | none                      |
| `/p/dist/**/*.js`            | `/p/dist`             | `Descend`            | `/p/dist/a`               |
| `/p/dist/*/**`               | `/p/dist`             | `Descend`            | `/p/dist/a`               |
| `/p/dist/*`                  | `/p/dist`             | `Descend`            | `/p/dist/a/b`             |
| `/p/dist/**/?`               | `/p/dist`             | `Descend`            | `/p/dist/ab`              |
| `**/*.log`                   | `/p/foo.log`          | `DescendAndMatch`    | `/p/foo.log/a`            |
| `/p/dist/**` (`dot = false`) | `/p/dist`             | `DescendAndMatch`    | `/p/dist/.cache`          |

### 15.6 Examples

The results under `dot = false`:

| Pattern             | Directory                      | Result            | Reason                                  |
| ------------------- | ------------------------------ | ----------------- | --------------------------------------- |
| `src/**/*.ts`       | `src`                          | `Descend`         | a `.ts` may lie below                   |
| `src/**/*.ts`       | `src/components`               | `Descend`         |                                         |
| `src/**/*.ts`       | `tests`                        | `Pruned`          | not under `src`                         |
| `src/**/*.ts`       | `src/main.ts` (as a directory) | `DescendAndMatch` | matches; `src/main.ts/x.ts` would match |
| `src/components`    | `src`                          | `Descend`         |                                         |
| `src/`              | `src`                          | `Match`           | `src/` names `src` itself (§15.2)       |
| `src/*`             | `src`                          | `Descend`         | `*` does not name `src/` (§15.2)        |
| `src/components`    | `src/components`               | `Match`           | exact; nothing continues below          |
| `src/components/**` | `src/components`               | `DescendAndMatch` | the globstar takes no segment (§15.2)   |
| `src/components/**` | `src/components/a`             | `DescendAndMatch` |                                         |
| `{src,lib}/**`      | `src`                          | `DescendAndMatch` |                                         |
| `{src,lib}/**`      | `docs`                         | `Pruned`          |                                         |
| `**/*.ts`           | `any/dir`                      | `Descend`         | `**` allows any depth                   |

Under `dot = true` three of these rows become covering results, because a trailing `/**` then takes every path below (§15.5). `src/components/**` gives `DescendAllAndMatch` at `src/components` and at `src/components/a`, and `{src,lib}/**` gives `DescendAllAndMatch` at `src`. The other rows stay as they are.

## 16. Unions

### 16.1 Definition

A union is the disjunction of one or more patterns, compiled into one matcher:

```
L(union) = L(P₁) ∪ L(P₂) ∪ … ∪ L(Pₙ)        ; n ≥ 1
```

- A union answers the same questions as a pattern: `is_match`, `match_dir` and `static_prefixes`. Which member matched is not part of the answer.
- A union of no patterns is the error `EmptyPatternSet` (§6.1).
- A union compiles whenever each of its members does. The limits of §6.2 apply to each member alone. An error that a member raises states which member it is (§6.3).
- A member given twice changes nothing.

A member that compiles but is negated is the error `NegatedInUnion`. In a disjunction, `!P` would add every path outside `L(P)` instead of taking `L(P)` away, so `["src/**", "!**/*.test.ts"]` would match `lib/a.ts`.

Selecting by one list and ignoring by another belongs to a walker (WALKER_SPEC §4).

### 16.2 Directory matching of a union

```
matches(union, d)    :=  matches(Pᵢ, d) for some i
may_below(union, d)  :=  may_below(Pᵢ, d) for some i
all_below(union, d)  :=  all_below of L(union)        (§15.5)
```

- A union is `Pruned` only where every member is.
- All-below is a property of the union's language, not of one member. One member that covers suffices, and members that each cover a part cover together: `a/*` takes the children of `a` and `a/*/**` everything deeper, so their union is `DescendAll` at `a` under `dot = true`.
- The limits on precision are those of §15.5, with the union read as the brace of its members.

## 17. Static Prefixes

`static_prefixes(P)` is a set of literal paths that the matches of `P` start with. A walker begins its traversal at them (WALKER_SPEC §7).

The set is sound: every path in `L(P)` is one of its members, or starts with one of them and a separator. The empty prefix `""` stands for every path.

A segment of a pattern is *literal* when it holds literal characters alone (§7.1): no `?`, `*`, class or globstar. The set is built from the expansions of `P` (§10.1) in four steps.

1. Each expansion gives one prefix: its text before its first segment that is not literal, with each escape resolved (§4.2). An expansion whose segments are all literal is a prefix as a whole.
2. The separators a prefix ends in are dropped.
3. A prefix that another one covers is dropped. A prefix covers itself and every path that continues it after a separator, and the empty prefix covers every prefix.
4. The prefixes are listed in byte order, so those under one directory follow each other.

| Pattern             | Static prefixes                  |
| ------------------- | -------------------------------- |
| `src/main.rs`       | `"src/main.rs"`                  |
| `src/lib/`          | `"src/lib"`                      |
| `src/*.ts`          | `"src"`                          |
| `src/**/*.ts`       | `"src"`                          |
| `**/*.ts`           | `""`                             |
| `/usr/*`            | `"/usr"`                         |
| `/*`                | `""`                             |
| `{src,test}/*.rs`   | `"src"`, `"test"`                |
| `{src,src/a}/*.rs`  | `"src"`                          |
| `{src,lib}/main.rs` | `"lib/main.rs"`, `"src/main.rs"` |

- A negated pattern has the one prefix `""`, since its matches may lie anywhere.
- The prefixes of a union are those of all its members' expansions, taken together through steps 3 and 4.
- A prefix is spelled as the pattern is. It keeps the pattern's case, while a case-insensitive match may differ in case (§13). It has `/` for every separator, while on Windows a matching path may hold `\` (§14.4).
- On Windows an escaped `\` matches nothing (§7.1). An expansion that has one among the literal characters it begins with gives no prefix, and a pattern whose expansions all do has an empty set. One after a wildcard or a class is not looked for: `src/*\\x` gives `"src"`, which is still sound.
- The set is built within the bound on memory of §6.2. A pattern with too many expansions to list gives shorter prefixes instead, down to the one that ends before its first brace. A shorter prefix is still sound.
- `split_prefix` cuts the pattern text instead, at one head and without expanding braces (§19).

## 18. Escaping a String

`escape(s)` is the pattern that matches the string `s` as written.

- It puts a `\` before every byte of `s` that is one of `* ? \ [ ] { } ,`, and before a `!` at position 0. This writes each meta byte in its literal form (§4.1).
- On Windows a `\` of a path is a separator (§2.2), so each `\` of `s` is written `/` instead.
- Every other byte is copied, `/` included.

Each character of `s` that is not a separator becomes a literal (§7.1), and each separator a `/` (§7.4). So for every non-empty `s`:

```
L(escape(s)) = { s }
```

Four notes qualify the equation:

- Under `case_insensitive` the language also holds the case variants of `s` (§13).
- On Windows it also holds the paths that differ from `s` only in which of `/` and `\` stands at each separator (§14.4).
- The result is within the length limit (§4.5) for every `s` of at most 32,768 bytes. A longer `s` may give a pattern that is `TooLong`.
- An empty `s` gives the empty pattern, which is the error `Empty` (§6.1).

`]`, `}` and `,` are escaped even where they would be literal. The result therefore keeps its meaning as a brace branch: `{` · `escape(a)` · `,` · `escape(b)` · `}` matches `a` and `b`.

The pattern for one string differs between platforms, as the answer for one path does (§14.4).

## 19. Splitting off the Literal Head

`split_prefix(P)` cuts the body of `P` (§4.3) in two, before its first segment that is not literal, and gives three parts.

| Part      | Value                                                                                        |
| --------- | -------------------------------------------------------------------------------------------- |
| `negated` | whether `P` is negated: the parity of its leading `!` run (§11.1)                            |
| `prefix`  | the text of the body before the cut, with each escape resolved (§4.2); a path, not a pattern |
| `rest`    | the text of the body from the cut on, as written                                             |

A segment is literal as in §17, with two additions:

- Braces are not expanded, so a segment that holds a brace is not literal, even when its branches are. A single-branch brace is no brace (§10.4), and its segment can be literal.
- On Windows a segment that holds an escaped `\` matches nothing (§7.1), and it is not literal.

When every segment of the body is literal, the cut stands at the end: `prefix` is the whole body, and `rest` is empty. Otherwise the cut stands at the start of the body or right after a `/`. Then `prefix` is empty or ends in `/`, and `rest` begins a segment.

| Pattern             | `negated` | `prefix`       | `rest`           |
| ------------------- | --------- | -------------- | ---------------- |
| `src/**/*.ts`       | false     | `src/`         | `**/*.ts`        |
| `src/index.ts`      | false     | `src/index.ts` | empty            |
| `**/*.ts`           | false     | empty          | `**/*.ts`        |
| `/*`                | false     | `/`            | `*`              |
| `{src,lib}/*.ts`    | false     | empty          | `{src,lib}/*.ts` |
| `{a}/x/*.ts`        | false     | `{a}/x/`       | `*.ts`           |
| `a\*b/*.ts`         | false     | `a*b/`         | `*.ts`           |
| `!src/**/*.test.ts` | true      | `src/`         | `**/*.test.ts`   |
| `a/!b*`             | false     | `a/`           | `\!b*`           |

- A `rest` that would begin with `!` is written with a `\` before it (§11.3), so `rest` is never negated.
- A `P` that does not compile raises its error (§6.1).
- `static_prefixes` gives a prefix for each expansion instead (§17).

The parts give the pattern back. With `N` the string `!` when `negated` holds and the empty string otherwise:

```
L(P)     =  L( N · escape(prefix) · rest )
L(body)  =  { prefix · r : r ∈ L(rest) }        ; { prefix } when rest is empty
```

The cut keeps the reading of every construct. A `**` that begins `rest` stands at the start of a pattern there, as it stood after a `/` before (§9.1), and the first position of `rest` is a segment start under dot protection (§12). With `case_insensitive`, a path of `L(body)` may also differ from `prefix` in case (§13). On Windows it may also differ in which of `/` and `\` stands at each separator (§14.4).

*Remark.* A pattern moves to another directory `D` as `N · escape(q) · rest`, where `q` is `prefix` joined to `D` as a path, with `.` and `..` resolved.

## Appendix A: Differences from Other Tools

| Behavior                                     | globstar                            | Bash                | picomatch                          | globset                        | fast-glob (npm)                   | fast-glob (crate)              | doublestar                                     |
| -------------------------------------------- | ----------------------------------- | ------------------- | ---------------------------------- | ------------------------------ | --------------------------------- | ------------------------------ | ---------------------------------------------- |
| `dot` default                                | `true` (matcher) / `false` (walker) | `false`             | `false`                            | `true` (no concept)            | `false`                           | `true` (no concept)            | `true` (`Glob`: `WithNoHidden()`)              |
| Case-insensitive                             | Unicode, default `false`            | `shopt nocaseglob`  | `nocase` option                    | `case_insensitive` builder     | `caseSensitiveMatch: false`       | no                             | `WithCaseInsensitive()` (`Glob` only), Unicode |
| `**` must own a segment                      | enforced                            | yes                 | yes                                | yes (with `literal_separator`) | yes                               | yes                            | yes                                            |
| `a/**` matches `a`                           | no (the directory `a`: yes, §15.2)  | partly (lists `a/`) | yes (`strictSlashes`: no)          | no                             | partly (walker: no; matcher: yes) | no                             | yes                                            |
| `**` in braces judged per expansion (§10.5)  | yes                                 | yes (expands first) | no (branch-local `.*`)             | no                             | yes (expands first)               | no                             | partly (not `**{/a,b}`)                        |
| `**` in a single-branch brace `{**}` (§10.4) | a star                              | a star              | keeps globstar                     | a group; `**` acts as `*`      | keeps globstar                    | a group (= `**`)               | a group (= `**`)                               |
| `**/X` matches the absolute `/a/X` (§9.4)    | yes                                 | n/a                 | yes                                | yes                            | n/a (walker)                      | yes                            | yes                                            |
| Extglobs                                     | no (literal)                        | yes (`shopt`)       | yes                                | no                             | yes                               | no                             | no                                             |
| POSIX character classes                      | no                                  | yes                 | yes                                | yes                            | yes                               | no                             | no                                             |
| `[/]` inside a class (§8.2)                  | parse error                         | literal             | partly (`/` or the literal text)   | never matches                  | never matches                     | never matches                  | partly (`Match`: `/`; `Glob`: error)           |
| First `]` is a member (§8.5)                 | yes                                 | yes                 | yes                                | yes                            | yes                               | yes                            | no (error)                                     |
| `[!a]` same as `[^a]`                        | yes (both negate)                   | yes                 | no (only `[^a]`; yes with `posix`) | yes                            | yes                               | yes                            | yes                                            |
| `?` and a class take                         | one character                       | one character       | one UTF-16 code unit               | one byte                       | one UTF-16 code unit              | one byte                       | one character                                  |
| Brace ranges `{1..10}`                       | no                                  | yes                 | yes                                | no                             | yes                               | no                             | no                                             |
| Brace nesting                                | ≤ 32                                | yes                 | yes                                | ≤ 100                          | yes                               | ≤ 10                           | yes                                            |
| Leading-`!` negation                         | yes                                 | n/a                 | yes                                | no (literal)                   | yes (an ignore pattern)           | yes                            | no (literal)                                   |
| `/` required in patterns                     | yes                                 | n/a                 | yes                                | partly                         | yes                               | yes                            | partly (`PathMatch`)                           |
| `\` is always the escape                     | yes                                 | yes                 | yes                                | partly                         | yes                               | yes ¹                          | partly (`PathMatch`)                           |
| `\` in a path is a separator (§14.2)         | platform-conditional                | no                  | partly (`windows` option)          | platform                       | n/a (walker)                      | platform ¹                     | platform (`PathMatch`)                         |
| Stray `]`, `}`, `)`                          | literal                             | literal             | literal                            | `}` is an error                | literal                           | literal                        | partly (`}`: `Glob` error)                     |
| Unclosed constructs                          | parse error                         | literal             | partly                             | error                          | partly (no error)                 | no match (`validate()` errors) | error                                          |
| `match_dir`                                  | yes                                 | n/a                 | no                                 | no                             | no                                | no                             | no                                             |
| `*` and `**` match `.` and `..` (dot on)     | yes                                 | no                  | no                                 | yes                            | no                                | yes                            | yes                                            |

`partly` stands for partial or conditional, and `n/a` for not applicable. ¹ On Unix. The crate has no platform switch for `\` in patterns and splits paths with `std::path::is_separator`.

Versions compared: Bash 5.2.37, picomatch 4.0.7, globset 0.4.22 (with `literal_separator(true)`), fast-glob 3.3.3 from npm, the fast-glob crate 1.1.2 and doublestar 4.10.3.

## Appendix B: Glossary

| Term                   | Meaning                                                                                                          |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Pattern                | The glob string, read as UTF-8 (§2.1).                                                                           |
| Path                   | The byte string being matched (§2.1).                                                                            |
| Character              | In a path, the UTF-8 encoding of one Unicode scalar value, or a byte outside every such encoding (§2.1).         |
| `Seps`                 | The set of separator bytes in a path (§2.2). `/` is always a member.                                             |
| Segment                | A run of non-separator bytes between separators; a path is segments joined by single separators (§2.3).          |
| Segment start          | Position 0, or a position right after a separator (§2.3).                                                        |
| `L(P)`                 | The set of paths a pattern denotes under the options in force (§2.4).                                            |
| Construct              | A literal character, `?`, `*`, `/`, a class, a globstar or a brace (§2.4).                                       |
| Wildcard               | `?`, `*`, the globstar and a negated class: the constructs dot protection restricts (§2.4, §12).                 |
| Body                   | The pattern without its leading `!` run (§4.3).                                                                  |
| Globstar               | A `**` that owns a whole segment (§9.1). Any other `**` is a star.                                               |
| Expansion              | One pattern obtained by choosing a branch in every brace (§10.1); a pattern denotes the union of its expansions. |
| Dot-protected position | A `.` at a segment start, under `dot = false` (§12). No wildcard takes it.                                       |
| `match_dir` results    | `Match`, `Pruned`, `Descend`, `DescendAndMatch`, `DescendAll`, `DescendAllAndMatch` (§15).                       |
| All-below              | Every path below a directory matches (§15.5). The two covering results, `DescendAll…`, carry it (§15.1).         |
| Union                  | The disjunction of several patterns, compiled into one matcher (§16).                                            |
| Static prefixes        | Literal paths every match starts with, each ending at a segment boundary (§17). Walkers seed from them.          |
| `escape`               | The pattern that matches a string as written (§18).                                                              |
| `split_prefix`         | A pattern cut before its first segment that is not literal: `negated`, `prefix` and `rest` (§19).                |
