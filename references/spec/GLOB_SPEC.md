# GLOB_SPEC: The Glob Pattern Language

**Status.** This document defines the glob dialect of the `globstar` Rust crate and the `@globstar/core` JS package. It is normative: where code, tests or other documents disagree with it, they are wrong.

**Conformance.** The executable form of this document is the corpus in `fixtures/corpus/`, which has one row per pattern, path and expected answer. On each platform the crate and the package run every row that applies there: a platform file runs on its own platform only, and `fixtures/ecosystem/` is skipped on Windows. A behavior is specified only where this document states it or a row pins it.

**Conventions.** Every sentence states what globstar does. The crate and the package behave alike unless one of them is named. Paragraphs headed *Remark* and all examples are informative.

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

- [Appendix A: Differences from Other Tools](#appendix-a-differences-from-other-tools)
- [Appendix B: Glossary](#appendix-b-glossary)

## 1. Scope

The language in brief:

| Pattern                  | Matches                                                     | Section |
| ------------------------ | ----------------------------------------------------------- | ------- |
| `*`                      | any run of bytes inside one segment, the empty run included | §7.3    |
| `?`                      | one byte inside a segment                                   | §7.2    |
| `[abc]`, `[a-z]`, `[!a]` | one byte of a set, of a range, or outside a set             | §8      |
| `{a,b}`                  | `a` or `b`                                                  | §10     |
| `**` as a whole segment  | any number of segments                                      | §9      |
| `/`                      | one separator                                               | §7.4    |
| `\x`                     | the byte `x` itself                                         | §4.2    |
| `!` at the start         | every path the rest of the pattern does not match           | §11     |

Every other byte matches itself.

### 1.1 In scope

- The pattern language shown above.
- Matching: the value of `is_match(P, path)` for every pattern `P` and path (§2–§14).
- Directory matching: the operation `match_dir` and the meaning of its six results (§15).
- Unions: the disjunction of several patterns (§16).
- Static prefixes: the literal heads every match of a pattern starts with (§17).
- Two operations on pattern text: `escape`, the pattern for a string, and `split_prefix`, a pattern cut at its literal head (§4.6, §4.7).

Filesystem traversal is the subject of [WALKER_SPEC.md](./WALKER_SPEC.md).

### 1.2 Out of scope

The following constructs are not part of the language. Where their syntax can occur in a pattern, the bytes are ordinary literals.

- Bash extglobs `@()`, `?()`, `*()`, `+()`, `!(...)`. The bytes `(`, `)`, `@`, `+` and `|` are literal, and a `?` or `*` inside keeps its wildcard meaning, so `@(a|b)` matches only the path `@(a|b)`. Alternation is written with a brace (§10) and negation with the leading `!` (§11).
- POSIX character classes `[[:alpha:]]`, collating elements `[[.a.]]` and equivalence classes `[[=a=]]` (§8.7).
- Bash brace ranges `{1..10}`, `{a..z}`.
- Regular-expression features such as backreferences, groups and lookaround.
- Gitignore re-inclusion, where a later rule cancels an earlier one. This belongs to a walker.
- Unicode case folding. Only ASCII folding is defined (§13).
- Shell expansions `~` and `$VAR`.

### 1.3 Compatibility

This document alone defines the dialect. It follows no other tool. Appendix A lists where other tools differ, and `fixtures/ecosystem/` holds the differences measured on their own test suites.

## 2. Model

### 2.1 Bytes

Matching is defined over bytes.

- A pattern is a Unicode string, read as its UTF-8 bytes. A JS string that holds a lone surrogate has no UTF-8 form, so it is not a pattern, and the JS package rejects it with a `TypeError`.
- A path is an arbitrary byte string. The Rust crate takes it as bytes. The JS package takes a string and encodes it as UTF-8, with U+FFFD in place of a lone surrogate.
- Only ASCII bytes carry a meta meaning. Every byte outside ASCII is literal.
- Comparison is byte for byte, and every construct consumes bytes, not characters (§14.3).

### 2.2 Separators

In a pattern, `/` is the only separator, on every platform. `\` is the escape (§4.2) and never a separator.

| Pattern        | Separator | Reading                                            |
| -------------- | --------- | -------------------------------------------------- |
| `src/main.rs`  | yes       | two segments                                       |
| `src\main.rs`  | no        | one segment, `srcmain.rs`, on every platform       |
| `src\\main.rs` | no        | one segment, `src\main.rs`, holding a literal `\`  |

A caller that has native paths rewrites them with `/` before using them as patterns. `escape` does so for a path to match as written (§4.6).

In a path, a separator is any byte of the set `Seps`. On Windows `Seps` holds `/` and `\`. On every other platform it holds `/` alone.

Wherever this document asks whether a path byte is a separator, it asks whether the byte is in `Seps`.

### 2.3 Segments

A path is a sequence of segments joined by single separator bytes. A segment is a possibly empty run of non-separator bytes. Position `i` of a path is a *segment start* when `i = 0` or `path[i − 1] ∈ Seps`. A segment is *dot-led* when its first byte is `.`.

A pattern is likewise read as segments between its `/` bytes. Every construct but the globstar (§9) lies within one segment. `*`, `?` and a class never consume a separator, and a `/` inside a brace branch is a pattern separator like any other.

### 2.4 The language of a pattern

A pattern `P` denotes a set of paths `L(P)`, and

```
is_match(P, path)  :=  path ∈ L(P)
```

A match covers the whole path (§14.1). `L(P)` depends on the two options of §3 and is always read under the options in force.

The formal statements of this document use this notation. Σ is the set of bytes `0..255`, Σ* the set of finite byte strings, and ε the empty string. `u · v` is the concatenation of `u` and `v`. `L(P) ⊆ Σ*` is the language of `P`, and `Seps ⊆ Σ` the separator set (§2.2). `P ≡ Q` says that the patterns `P` and `Q` denote the same language.

The language is compositional. Each construct of §7–§10 denotes a set of byte strings, a sequence denotes the concatenation of its parts' languages, the leading `!` (§11) complements, and two cross-cutting rules, dot protection (§12) and case folding (§13), restrict or widen what the wildcards consume.

## 3. Options

Matching takes two options. They change `L(P)` only. Parsing does not depend on them.

| Option             | Default (matcher) | Default (walker) | Defined in |
| ------------------ | ----------------- | ---------------- | ---------- |
| `dot`              | `true`            | `false`          | §12        |
| `case_insensitive` | `false`           | `false`          | §13        |

### 3.1 `dot`

Whether a wildcard may consume a `.` that starts a segment (§12).

| Setting       | `*.txt` on `.txt` | `**/*` on `a/.b` | To match a dotfile                               |
| ------------- | ----------------- | ---------------- | ------------------------------------------------ |
| `dot = false` | no match          | no match         | name the dot (`.*`, `[.]*`) or set `dot = true`  |
| `dot = true`  | match             | match            |                                                  |

Under `dot = true`, `*` and `**` also match the names `.` and `..`, so `public/**` matches `public/../secret.txt`. A path is matched as the bytes given and never resolved (§14.2). A caller that matches paths from outside normalizes them first.

### 3.2 `case_insensitive`

Whether ASCII letters compare case-folded (§13).

### 3.3 No other options

Every construct of the language is always in force. Brace expansion, the globstar and the escape cannot be disabled. A literal brace is written `\{a,b\}`. There is no option for Unicode case folding either. A caller who needs it normalizes pattern and path first (§13).

## 4. Lexical Rules

### 4.1 Meta bytes and scopes

The meta bytes are `* ? \ [ ] { } ,`, and `!` at the start of the pattern. Every other byte, and every non-ASCII byte, is literal. The meta bytes form three groups.

| Group       | Bytes       | Rule                                                                                                                                    | Literal form                 |
| ----------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| Always meta | `* ? \`     | `*` and `?` are wildcards (§7); `\` is the escape (§4.2)                                                                                | `\*`, `\?`, `\\`             |
| Scoped      | `[ ] { } ,` | an opener starts a scope that must be closed; a closer, and the `,` between the branches of a brace, is meta only inside its open scope | `\[`, `\]`, `\{`, `\}`, `\,` |
| Prefix      | `!`         | negates only as a leading run (§4.3, §11); elsewhere literal                                                                            | `\!`                         |

- `[` opens a class. A class that is not closed is the error `UnterminatedClass` (§6.1).
- `{` opens a brace. A brace that is not closed is the error `UnterminatedBrace`.
- `]`, `}` and `,` with no open scope are literal. `a]b` matches `a]b`, `a,b` matches `a,b`, and `{a,}}` is the brace `{a,}` followed by a literal `}`, matching `a}` and `}`.
- `|`, `@`, `+`, `(` and `)` have no meaning, so `file(1).txt` and `@(a|b)` are literal (§1.2).

Inside a class the bytes have the roles of §8.3 instead. There `*`, `?`, `{`, `}` and `,` are plain members.

### 4.2 The escape `\`

`\` is the escape character everywhere in a pattern, in classes and braces included. Its meaning depends on the byte `X` after it.

| Next byte          | Result                                                                      |
| ------------------ | --------------------------------------------------------------------------- |
| `/`                | the error `EscapedSeparator`                                                |
| end of the pattern | the error `TrailingBackslash`                                               |
| any other `X`      | the literal byte `X`, whether `X` is a meta byte (`\*`) or not (`\a` ≡ `a`) |

`\\` is a literal `\`. A literal never matches a separator byte (§7.1), so on Windows an escaped backslash matches nothing (§14.4).

*Remark.* No file name on any platform contains a `/`, so an escaped separator could never match. Reporting it is more useful than a pattern that matches nothing.

### 4.3 The leading `!`

A run of `!` bytes at position 0 is read before anything else.

1. The run is counted.
2. An odd count is one negation (§11), and an even count is none.
3. The body starts at the first byte after the run. Every later `!` is literal.

The run belongs to the pattern as a whole. It is read before braces (§10.1), so `{!a,b}` holds no negation, and no option disables it (§11.4). A body that is empty after the run (`!`, `!!`) is the error `Empty` (§6.1).

### 4.4 Scopes

A class or brace is read from its opener to its own closer by its own rules (§8.3, §10), without regard to the enclosing text. The first opener owns the input, so a closer inside an inner scope is invisible to the outer one.

| Pattern  | Reading                                                                         | Result              |
| -------- | ------------------------------------------------------------------------------- | ------------------- |
| `[{]}`   | the class holds `{` and closes at `]`; the `}` is literal                       | matches `{}`        |
| `{[}]`   | the brace opens; the class takes `}` as a member and closes at `]`; no `}` left | `UnterminatedBrace` |
| `[}{]`   | the class holds `}` and `{`                                                     | matches `}` or `{`  |
| `{a,[]}` | the brace opens; the class takes `]` as its first member; no second `]` follows | `UnterminatedClass` |
| `[(])`   | the class holds `(`; the `)` is literal                                         | matches `()`        |

A pattern that is balanced to the eye but crossed in structure, such as `{[}]`, is an error rather than literal text.

### 4.5 Length

A pattern longer than 65,536 bytes of UTF-8 is the error `TooLong` (§6.1).

### 4.6 Escaping a string

`escape(s)` is the pattern that matches the string `s` as written. It puts a `\` before every byte of `s` in `* ? \ [ ] { } ,`, and before a `!` at position 0, which writes each meta byte in its literal form (§4.1). On Windows, where a `\` of a path is a separator (§2.2), each `\` of `s` is written `/` instead. Every other byte, `/` included, is copied.

- Each byte of `s` that is not a separator becomes a literal (§4.2), and each separator a `/` (§7.4), so `L(escape(s)) = {s}` (§7.1) for every non-empty `s` whose result is within the length limit (§4.5), as it is for every `s` of at most 32,768 bytes. With `case_insensitive` the language also holds the case variants of `s` (§13). On Windows it also holds the paths that differ from `s` only in which of `/` and `\` each separator is (§14.4).
- The scoped bytes are escaped outside a scope too, so the result keeps its meaning as a brace branch: `{` · `escape(a)` · `,` · `escape(b)` · `}` matches `a` and `b`.
- An empty `s` gives the empty pattern, the error `Empty` (§6.1).
- The pattern for one string differs between platforms, as the answer for one path does (§14.4).

### 4.7 Splitting off the literal head

`split_prefix(P)` cuts `P` before the first segment that is not literal, and gives three parts. The *body* is `P` without its leading `!` run.

- `negated` is the leading `!` run read by parity (§4.3, §11.1).
- `prefix` is the body's text before the cut, with each escape resolved (§4.2). It is a path, not a pattern.
- `rest` is the body's text from the cut on, as written.

A segment is literal when it holds literal bytes alone (§7.1): no `*`, `?`, class or brace. A single-branch brace is literal (§10.4), and so are `]`, `}` and `,` outside a scope (§4.1). On Windows a segment that holds an escaped `\` matches nothing (§4.2), and it is not literal here.

| Pattern             | `negated` | `prefix`       | `rest`           |
| ------------------- | --------- | -------------- | ---------------- |
| `src/**/*.ts`       | false     | `src/`         | `**/*.ts`        |
| `src/index.ts`      | false     | `src/index.ts` |                  |
| `**/*.ts`           | false     |                | `**/*.ts`        |
| `/*`                | false     | `/`            | `*`              |
| `{src,lib}/*.ts`    | false     |                | `{src,lib}/*.ts` |
| `{a}/x/*.ts`        | false     | `{a}/x/`       | `*.ts`           |
| `a\*b/*.ts`         | false     | `a*b/`         | `*.ts`           |
| `!src/**/*.test.ts` | true      | `src/`         | `**/*.test.ts`   |
| `a/!b*`             | false     | `a/`           | `\!b*`           |

- The cut follows a `/`, so a non-empty `prefix` ends in `/` and `rest` begins a segment. A body whose segments are all literal is all `prefix`, with an empty `rest`.
- Braces are not expanded. A brace ends the head even when its branches are literal. `static_prefixes` gives a head for each expansion instead (§17).
- A `rest` that would begin with `!` is written with a `\` before it (§11.3), so `rest` is never negated.
- A `P` that does not compile raises its error (§6.1).

With `N` the string `!` when `negated` and the empty string otherwise:

```
P        ≡  N · escape(prefix) · rest
L(body)  =  { prefix · r : r ∈ L(rest) }        ; { prefix } when rest is empty
```

The cut keeps every construct's reading, since the language is compositional (§2.4). A `**` that begins `rest` begins a segment there as it did after the `/` (§9.1), and so does the first segment start under dot protection (§12). With `case_insensitive`, a path of `L(body)` may also differ from `prefix` in case (§13). On Windows it may also differ in which of `/` and `\` each separator is (§14.4).

So `P` moves to another directory `D` as `N · escape(q) · rest`, where `q` is `prefix` joined to `D` as a path, with `.` and `..` resolved.

## 5. Grammar and Equivalences

### 5.1 Grammar

```bnf
Pattern       ::= Negation? Sequence        ; the Sequence is not empty (§6.1, Empty)
Negation      ::= "!"+                      ; leading run; its parity decides (§4.3, §11)
Sequence      ::= Atom*
Atom          ::= Literal | Escaped | Separator | AnyChar | Star | Globstar
               |  CharClass | Brace

Literal       ::= a byte with no meta role at this position
Escaped       ::= "\" Byte                  ; `\X` is the literal byte X; X is not `/` (§4.2)
Separator     ::= "/"
AnyChar       ::= "?"
Star          ::= "*"+                      ; a run of stars that is not a Globstar (§5.2)
Globstar      ::= "**"                      ; exactly two, where they own a segment (§9.1)

CharClass     ::= "[" ("!" | "^")? CharClassItem+ "]"
CharClassItem ::= Range | RangeEnd
Range         ::= RangeEnd "-" RangeEnd     ; a first-position `]` can start one (§8.5);
                                            ; a `-` right after a Range is a member
RangeEnd      ::= Literal | Escaped         ; `[\a-c]` ≡ `[a-c]`

Brace         ::= "{" Sequence ("," Sequence)+ "}"
                                            ; `{...}` with no comma is literal (§10.4);
                                            ; a branch may be empty (§10.3)
```

### 5.2 Equivalences

The following spellings denote the constructs on the right. They change nothing about the language and only state which construct a spelling is.

| Spelling                                                    | Reads as                    | Rule                                                               |
| ----------------------------------------------------------- | --------------------------- | ------------------------------------------------------------------ |
| a run of stars `***`                                        | one `*`                     | a star run inside a segment is one star                            |
| `**` that does not own a segment (`a**b`, `a/**b`, `a**/b`) | `*` (`a*b`, `a/*b`, `a*/b`) | §9.1                                                               |
| `**/**/`                                                    | one `**/`                   | §9.6                                                               |
| `{a}` (no comma)                                            | the literal `{a}`           | §10.4; the braces are plain bytes, so a `**` beside them is a star |
| `\X` with an ordinary `X`                                   | `X`                         | §4.2                                                               |
| `[a-]`, `[-a]`                                              | `a` or `-`                  | §8.3: a `-` at the edge of a class is a member                     |

Beside a brace, whether a `**` owns a segment is judged on each expansion (§10.5).

## 6. Errors and Limits

### 6.1 Compile-time errors

Compilation rejects exactly the following inputs. There is no other failure. A pattern either compiles or raises one of these errors.

| Error                 | Example                | Rule                                                                                             |
| --------------------- | ---------------------- | ------------------------------------------------------------------------------------------------ |
| `Empty`               | `""`, `!`, `!!`        | no pattern to match or to negate (§4.3)                                                          |
| `TooLong`             | more than 65,536 bytes | §4.5                                                                                             |
| `UnterminatedClass`   | `[abc`, `[]`, `[/]`    | an opener needs its closer (§4.1); a `/` ends the segment (§8.2); a first `]` is a member (§8.5) |
| `UnterminatedBrace`   | `{a,b`                 | an opener needs its closer (§4.1)                                                                |
| `TrailingBackslash`   | `foo\`                 | nothing to escape (§4.2)                                                                         |
| `EscapedSeparator`    | `a\/b`                 | §4.2                                                                                             |
| `InvalidRange`        | `[z-a]`                | the end of a range is below its start (§8.1)                                                     |
| `BraceNestingTooDeep` | 33 nested `{`          | §6.2                                                                                             |
| `EmptyPatternSet`     | a union of no patterns | §16.1                                                                                            |
| `NegatedInUnion`      | a union member `!b`    | the Rust crate takes no negated member in a union (§16.1)                                        |

A stray `]`, `}`, `(` or `)` is not an error but a literal byte (§4.1). The spellings of §5.2 are not errors.

### 6.2 Limits

Two limits are resource guards and not rules of the language. A pattern inside them means what §7–§13 say, and a pattern outside them is refused.

- Length: 65,536 bytes (§4.5).
- Nesting: braces nest up to 32 levels deep, and deeper nesting is the error `BraceNestingTooDeep`. The depth counts every `{` as it opens, including one that turns out to be literal (§10.4). Braces side by side do not nest.

Nothing else is bounded. Every pattern within these limits compiles. The number of branches, the breadth of a product `{a,b}{c,d}…`, braces beside a `**` and braces whose branches cross a `/` make no difference. Compile time and memory grow with the length of the pattern, not with the number of its expansions.

### 6.3 Reporting

An error names its kind as in §6.1 and, where it has a position, a byte offset into the UTF-8 pattern. The offset points at the `[` or `{` of an unterminated class or brace, at the `\` of an escaped separator, or at the first byte of an invalid range. An error raised by one member of a union identifies the member by its position in the list, counting every member given (§16.1).

## 7. Literals, `?`, `*` and `/`

### 7.1 Literal

A literal byte matches that byte, once. A literal that is a separator byte on the platform (`\` on Windows, §2.2) matches nothing, because only a pattern `/` (§7.4) and a globstar (§9) consume a separator.

### 7.2 `?`

`?` matches exactly one byte that is not in `Seps`. It does not match the empty string, and it consumes one byte, not one character (§14.3).

### 7.3 `*`

`*` matches zero or more bytes not in `Seps`. It matches the empty string (`foo*bar` matches `foobar`) and never crosses a separator (`src/*` does not match `src/a/b`). A run of stars inside a segment is one star (§5.2).

### 7.4 `/`

A pattern `/` consumes exactly one separator byte of the path. `a/b` does not match `a//b`, and `a//b` requires two separators. The only places where a run of separators is accepted belong to the globstar (§9.5).

## 8. Character Classes

A class is one construct that consumes one byte chosen from a set.

### 8.1 Forms

| Form       | Kind    | Matches                                |
| ---------- | ------- | -------------------------------------- |
| `[abc]`    | set     | `a`, `b` or `c`                        |
| `[a-z]`    | range   | any byte from `a` to `z` inclusive     |
| `[abc0-9]` | mixed   | a member of the set or of the range    |
| `[!abc]`   | negated | any byte that is none of `a`, `b`, `c` |
| `[^abc]`   | negated | the same as `[!abc]`                   |

A range whose end is below its start (`[z-a]`) is the error `InvalidRange` (§6.1). The comparison is byte-level and case-sensitive under every option (§13).

### 8.2 A class is segment-local

A class closes inside the segment that contains it. A `/` in a class, written directly (`[/]`, `[a/b]`, `[^/]`) or escaped (`[\/]`), ends the segment before a closer was found, and the pattern is the error `UnterminatedClass`.

At match time a class never matches a separator, whatever its polarity, so `[^abc]` does not match `/`. On Windows this holds for `\` as well (§14.4). There `[^abc]` rejects `\`, and the positive class `[\\]` never matches. On other platforms `\` is an ordinary byte and `[\\]` matches it.

### 8.3 Bytes inside a class

| Byte                                   | Role            | Where                                                                                                          |
| -------------------------------------- | --------------- | -------------------------------------------------------------------------------------------------------------- |
| `]`                                    | closer          | anywhere but the first position (§8.5)                                                                         |
| `-`                                    | range separator | between two members, a first-position `]` included; a member next to `[` or the closer, or right after a range |
| `!`, `^`                               | negation marker | immediately after `[`                                                                                          |
| `\`                                    | escape          | anywhere; the next byte becomes a literal member (§4.2)                                                        |
| `/`                                    | not allowed     | anywhere: `UnterminatedClass` (§8.2)                                                                           |
| `*`, `?`, `{`, `}`, `(`, `)`, `@`, `+` | literal         | meta bytes outside a class are plain members inside                                                            |
| any other byte                         | literal         |                                                                                                                |

Escapes inside a class follow §4.2, so `\X` is the member `X`, whatever `X` is.

| Pattern            | Result                  | Rule                                                 |
| ------------------ | ----------------------- | ---------------------------------------------------- |
| `[?*!(]`           | class `{?, *, !, (}`    | meta bytes are plain members inside                  |
| `[a-z]`            | range `a..z`            | `-` between two members                              |
| `[a\-z]`           | class `{a, -, z}`       | an escaped `-` is a member                           |
| `[\a-c]`, `[a-\c]` | range `a..c`            | an escaped byte can end a range                      |
| `[a-c-e]`          | class `{a..c, -, e}`    | a `-` right after a range is a member                |
| `[]-a]`            | range `]..a`            | a first-position `]` can start a range (§8.5)        |
| `[-abc]`, `[abc-]` | class with `-`          | `-` next to a bracket is a member                    |
| `[!abc]`           | negated `{a, b, c}`     | `!` in first position                                |
| `[\!abc]`          | positive `{!, a, b, c}` | the escape overrides the negation marker             |
| `[]]`              | class `{]}`             | §8.5                                                 |
| `[!]]`             | negated `{]}`           | a first `]` after the negation marker                |
| `[\]]`             | class `{]}`             | escaped form                                         |
| `[\]`              | `UnterminatedClass`     | the escape consumes the only `]`                     |
| `[a\`              | `TrailingBackslash`     | the pattern ends inside the escape                   |
| `[]`               | `UnterminatedClass`     | the first `]` is a member; no closer follows         |
| `[/]`, `[\/]`      | `UnterminatedClass`     | a separator in a class (§8.2)                        |
| `[\\]`             | class `{\}`             | matches `\` on Unix; never matches on Windows (§8.2) |

### 8.4 Negated classes and `dot`

A negated class is a wildcard for the purpose of dot protection (§12). Under `dot = false`, `[!a]` at a segment start does not match `.`, and under `dot = true` it does. A positive class that lists `.` (`[.]`, `[.a]`) matches `.` under either setting, because it names the dot.

### 8.5 The first `]`

A `]` immediately after `[`, `[!` or `[^` is a member, not the closer.

- `[]]` matches `]`, `[!]]` matches any byte but `]`, and `[]-]` matches `]` or `-`.
- A first `]` can start a range. `[]-a]` is the range `]..a`, which holds `^`, `_` and `` ` ``.
- `[]`, `[!]` and `[^]` are `UnterminatedClass`, because the `]` is a member and no closer follows.

### 8.6 A class consumes one byte

Like every construct (§14.3), a class matches one byte. A non-ASCII character inside a class stands for its UTF-8 bytes, each a member of its own, and a range with a non-ASCII end ranges over bytes. So `[é]` is the class `{0xC3, 0xA9}` and never matches `é`, which is two bytes. One of several characters is matched with a brace, as in `{é,è}`.

### 8.7 POSIX classes

`[[:alpha:]]` is the class `[[:alpha:]`, with the members `[`, `:`, `a`, `l`, `p` and `h`, followed by a literal `]`. It matches `a]` and never a letter on its own (§1.2).

## 9. The Globstar `**`

`**` is the only wildcard that may consume a separator.

### 9.1 A globstar owns a segment

`**` is a globstar if and only if it is preceded by `/` or the start of the pattern and followed by `/` or the end of the pattern. Otherwise it is two stars, which collapse to one (§5.2).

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

A globstar matches any byte string, separators and the empty string included. By §9.1 it either ends the pattern or is followed by a `/`. With that `/` it matches zero or more whole segments, each with the separator after it:

```
L(**)   = Σ*                                            ; a globstar that ends the pattern
L(**/)  = { w ∈ Σ* : w = ε or w ends in a separator }   ; a globstar and the `/` after it
```

The `/` before a globstar is an ordinary separator (§7.4). So:

```
L(a/**)    = { "a/" · w : w ∈ Σ* }                       ; a/, a/x, a/x/y, …; not a
L(**/b)    = { w · "b" : w = ε or w ends in / }          ; b, x/b, x/y/b, …; not xb
L(a/**/b)  = { "a/" · w · "b" : w = ε or w ends in / }   ; a/b, a/x/b, a/x/y/b, …
```

Under `dot = false` every segment start inside a globstar is dot-protected (§12).

### 9.3 `a/**` and the forms of `a`

| Path    | `is_match` | Reason                     |
| ------- | ---------- | -------------------------- |
| `a`     | false      | the prefix `a/` is missing |
| `a/`    | true       | `a/` and the empty suffix  |
| `a/b`   | true       |                            |
| `a/b/c` | true       |                            |

A directory and everything below it is selected by `{a,a/**}`. §15.3 gives the `match_dir` answers for the same forms.

### 9.4 A leading `**/`

A pattern that begins with `**/X` means "`X` at any depth". By §9.2 the `**/` takes nothing, or anything that ends in a separator, so every form of root is accepted. These are relative paths (`foo`, `a/foo`), Unix absolute paths (`/foo`, `/a/foo`), UNC paths (`//server/share/foo`) and drive-letter paths (`C:/a/foo`, where `C:` is an ordinary segment). A pattern that begins with `/**/X` requires the absolute form.

| Pattern | `/` | `/b` | `a/b` | `b` |
| ------- | --- | ---- | ----- | --- |
| `**`    | yes | yes  | yes   | yes |
| `**/`   | yes | no   | no    | no  |
| `**/b`  | no  | yes  | yes   | yes |
| `/**/b` | no  | yes  | no    | no  |

### 9.5 Lenient separators at a globstar

A pattern `/` consumes exactly one separator byte (§7.4), so outside a globstar the path needs as many separators as the pattern writes. A globstar takes any byte string (§9.2), a run of separators included. A run is therefore accepted wherever a globstar can take it, and nowhere else:

- Inside a pattern, `a/**/b` matches `a//b` and `a/x//y/b`.
- At the start, a leading `**/` takes the separators of a root (§9.4), so `**/foo` matches `/foo` and `//server/share/foo`.

No other construct is lenient. `a/b` does not match `a//b`, and neither does `**/a/b`, whose globstar ends before the `a`.

### 9.6 Consecutive and independent globstars

`**/**/` is one `**/` (§5.2), and the language is unchanged. Two globstars in one pattern are independent, also in different branches of a brace. In `{src/**,lib/**}` neither is merged with or bound to the other.

## 10. Braces

A brace `{A,B,…}` lists alternatives. The pattern matches a path when it matches with one of the branches in the brace's place.

### 10.1 The expansion equation

A brace denotes a union. For any fragments `pre` and `post` and branches `A`, `B`, …:

```
L( pre{A,B,…}post ) = L( pre A post ) ∪ L( pre B post ) ∪ …
```

Each expansion is read as a pattern of its own under every rule of this document. A construct in or beside a brace is therefore judged on each expansion, with the neighbors it has there (§10.5).

Two rules bound the equation:

1. The leading `!` is read before expansion (§4.3). `{!a,b}` expands to the body `!a`, whose `!` is literal.
2. An empty expansion denotes ε and is no error. The empty branch of `{a,}` contributes the empty string. The error `Empty` (§6.1) applies to the pattern as written.

The equation operates on tokens, not on bytes. A branch is spliced in as a unit, and tokens never fuse across the splice. `*{,a}*` is `L(* ε *) ∪ L(* a *)`, and the two stars of the empty expansion remain two stars, which collapse to one (§5.2). They do not form a `**`.

### 10.2 Forms

| Form         | Matches                                   |
| ------------ | ----------------------------------------- |
| `{a,b,c}`    | `a`, `b` or `c`                           |
| `{a*b,c?}`   | a branch may hold wildcards               |
| `{a,{b,c}}`  | nested braces: `a`, `b` or `c`            |
| `{a,b}{c,d}` | a product: `ac`, `ad`, `bc`, `bd`         |

### 10.3 Empty branches

`{a,}` is legal and denotes `a` or the empty string.

### 10.4 Single-branch braces

`{a}`, with no comma, is not a brace. It is the three literal bytes `{a}`.

The literal `{` or `}` is a plain byte and no segment boundary, so a `**` beside it is a star (§9.1): `{**}` ≡ `{*}`, which matches `{a}` and not `{a/b}`, and `{a/**}` ≡ `{a/*}`. A `**` with `/` on both sides stays a globstar, so `{a/**/b}` matches `{a/x/y/b}`.

A separator stays structural and never becomes literal content. `x{a/b}y` is the two-segment pattern `x{a` / `b}y`, exactly like `x\{a/b\}y`.

### 10.5 Braces with other constructs

Each rule here applies the equation of §10.1. A construct is judged on the expansion it stands in.

**The globstar.** Whether a `**` owns a segment (§9.1) is judged on each expansion, by what stands next to the `**` there. A brace therefore neither gives a `**` a power it lacks outside nor takes away a power it has, and the same `**` can be a globstar in one expansion and a star in another.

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

- It takes a run of separators (§9.5). `x{/,y}{**,a}/z` contains the expansion `x/**/z` and matches `x//z`, and `{a,/**}/{**/x,b}` matches `a//x`.
- A leading `**/` accepts every root (§9.4). In `{**/a,README}` only the expansion `**/a` begins with `**/`, so the pattern matches `/a` and not `/README`.
- Globstars in different branches are independent (§9.6), as in `{src/**/*.ts,lib/**/*.js}`.

**Classes.** A branch may hold a class, as in `{[ab],c}`. Brace and class scopes are independent (§4.4).

**Dot protection.** A segment start is judged on the expansion it stands in (§12).

### 10.6 Limits and cost

An unclosed brace (`{a,b`) is `UnterminatedBrace` (§4.1), and nesting is bounded at 32 levels (§6.2). Nothing else about braces is bounded. The cost of compiling and matching a pattern is bounded by the pattern's length, not by the number of its expansions (§6.2). A product `{a,b}{c,d}{e,f}…`, or braces whose branches cross a `/`, does not multiply the work.

## 11. Negation

### 11.1 Parity

A run of `!` at the start of a pattern (§4.3) negates the whole pattern, so `!P` matches exactly the paths `P` does not. An odd run negates and an even run cancels: `!!foo` ≡ `foo`, and `!!!foo` ≡ `!foo`.

```
L(!P) = Σ* \ L(P)
```

### 11.2 Whole-pattern only

There is no negation of a segment. A `!` outside the leading run is literal (§4.3). `!(foo)` is one negation of the literal body `(foo)` and matches every path but `(foo)`.

### 11.3 A literal leading `!`

A name that starts with `!` is matched with an escape. `\!foo` matches `!foo`, and so does `[\!]foo`. `[!]foo` does not, because by §8.5 its `]` is a member and the class is unterminated.

### 11.4 Options

The leading `!` is syntax, and no option disables it. §15.4 and §16.1 state what a negated pattern means to `match_dir` and to a union.

## 12. Dot Protection

Under `dot = false` (§3.1), a position `i` of a path is *dot-protected* when `path[i] = '.'` and `i` is a segment start (§2.3). A segment that starts at a protected position matches only a pattern segment whose first construct takes the `.` by name:

- a literal `.`, or a positive class that lists `.` (a range such as `[,-.]` counts), takes it;
- a `*` there matches nothing, not even the empty string, so `*.txt` does not match `.txt` and `*.*` does not match `.a`;
- `?` and a negated class do not take the `.`;
- braces are judged per expansion (§10.1), so `{*,.}a` matches `.a` through its expansion `.a`, and `*{.a,b}` does not;
- a `**` is itself unaffected, but every segment start inside it is subject to the rule, so `**` matches neither `a/.b` nor `.a/b` (§9.2).

Under `dot = true` no position is protected. `*`, `?`, negated classes and `**` consume a leading `.` like any byte, also in the names `.` and `..` (§3.1).

## 13. Case Folding

Under `case_insensitive` (§3.2), ASCII letters compare case-folded wherever a pattern byte meets a path byte. `*.ts` matches `MAIN.TS`, and `[A-Z]` matches `a`.

Case folding is a rule of matching, not of syntax. Parsing does not depend on the option, so every validity check is byte-level and case-sensitive. `[a-A]` is `InvalidRange` under `case_insensitive = true` too, and an error describes the pattern as written.

Folding covers ASCII only (§14.3). Non-ASCII bytes compare verbatim, so `café.txt` matches `CAFé.txt` and not `CAFÉ.txt`. A caller who needs Unicode folding normalizes pattern and path first, for instance to NFKC and lower case.

## 14. Matching a Path

### 14.1 Whole-path matching

`is_match(P, path) := path ∈ L(P)` (§2.4). A match covers the whole path. There is no substring matching, and no anchoring beyond that.

### 14.2 Separators on the path side

The matcher recognizes the set `Seps` (§2.2) wherever it asks whether a byte is a separator. Each pattern `/` consumes exactly one separator byte (§7.4), and runs are accepted only at a globstar (§9.5). The matcher does not:

1. rewrite `\` to `/`: a separator byte is recognized, never substituted;
2. collapse `//` in a pattern: each `/` is a strict separator;
3. collapse `//` in a path: only a globstar absorbs a run (§9.5);
4. resolve `.` or `..`: they are matched as bytes;
5. resolve symbolic links: that is a walker's task.

### 14.3 Bytes, not characters

Matching is byte-wise (§2.1). `?` consumes one byte and not one code point, so a three-byte character is matched by `???`. A class consumes one byte (§8.6), and case folding sees ASCII bytes only (§13).

### 14.4 Platforms

The same pattern and path can match on one platform and not on another, because `Seps` differs (§2.2). On Windows a path may use `\`, a literal `\` in a pattern (`\\`) matches nothing, and a class never matches `\` (§7.1, §8.2). A caller who needs the same answer on every platform rewrites paths with `/` first.

## 15. Directory Matching

### 15.1 Definition

For a pattern `P` and a directory path `d`, `match_dir(P, d)` answers three questions and returns one of six results.

| Question                     | Name                | Meaning                                   |
| ---------------------------- | ------------------- | ----------------------------------------- |
| does `d` match?              | `matches`           | `d ∈ L(P)`                                |
| may something below match?   | `may_match_below`   | some path below `d` may be in `L(P)`      |
| does everything below match? | `matches_all_below` | every path below `d` is in `L(P)` (§15.5) |

The third implies the second.

`d` is the directory's path, written without a trailing `/`. A pattern can also name a directory with one (`src/`, `**/node_modules/`), and `d · "/"` is a string of its own. `match_dir` does not answer for it; `is_match(P, d · "/")` does. The two are kept apart because uses read `d · "/"` differently. `*` and `**` match the empty string, so `src/*` and `src/**` both match `src/`. A consumer that selects directories does not take `src` for `src/*`, which names what is inside it, while one that ignores paths skips `src` whole for `src/*` and `src/**` alike.

| Result               | `matches` | `may_match_below` | `matches_all_below` |
| -------------------- | --------- | ----------------- | ------------------- |
| `Match`              | true      | false             | false               |
| `Pruned`             | false     | false             | false               |
| `Descend`            | false     | true              | false               |
| `DescendAndMatch`    | true      | true              | false               |
| `DescendAll`         | false     | true              | true                |
| `DescendAllAndMatch` | true      | true              | true                |

`DescendAll` and `DescendAllAndMatch` are the *covering results*, which state that every path below `d` matches.

The names read from the pattern's side. Each use reads the facts its own way:

- Selecting files: descend into `d` while `may_match_below` holds.
- Selecting directories: the same, and take `d` when `d` matches, or when `d · "/"` matches a pattern written with a trailing `/`.
- Excluding files: skip `d` whole once `matches_all_below` holds. No test below `d` is needed once `may_match_below` is false.
- Ignoring paths, where an ignored directory hides what is inside it: as for excluding files, and skip `d` whole when `d` or `d · "/"` matches (WALKER_SPEC §3.2).

### 15.2 Semantics

```
below(d)         := Σ⁺                               if d = ""   (the walk root)
                    { d · "/" · w : w ∈ Σ⁺ }         otherwise

matches(P, d)    := d ∈ L(P)
may_below(P, d)  := below(d) ∩ L(P) ≠ ∅
all_below(P, d)  := see §15.5
```

`d · "/"` is not below `d`: it is the other spelling of `d` (§15.1). So `match_dir("src/", "src")` is `Pruned`, and `match_dir("src/*/", "src")` is `Descend` for `src/a/`.

`matches` is exact. The two flags about "below" are guarantees in one direction:

- `may_match_below = false` guarantees that nothing below `d` matches. It is never reported while `may_below(P, d)` holds. `true` can be conservative, and at the root (`d = ""`) it is `true` for every pattern.
- `matches_all_below = true` guarantees that everything below `d` matches. It is never reported unless `all_below(P, d)` holds. `false` can be conservative (§15.5).

### 15.3 The query path

`d` is taken as the bytes given and is never normalized.

- A directory is passed without a trailing separator, as a listing names it: `a`, not `a/`, and a drive as `C:`, not `C:/`. `match_dir("src", "src")` is `Match`.
- The root of a walk is passed as `""`. There `may_match_below` is `true` for every pattern (§15.2), and a covering result speaks of the paths of §15.5, which begin with a non-empty segment. The root of the filesystem has no form of its own: at `""`, `{?*,?*/**}` is `DescendAll`, yet `/a` does not match it.
- A trailing separator is not removed, so `d = "a/"` asks about the paths that start with `a//`. So `match_dir("a/b", "a/")` is `Pruned`, and so is `match_dir("/p/**", "/")`, where `/` asks about the paths below `//`.

The forms of `a` against `a/**`, under `dot = false`:

| Directory | `match_dir("a/**", d)` | Reason                                                        |
| --------- | ---------------------- | ------------------------------------------------------------- |
| `a`       | `Descend`              | `a` does not match; `a/x` may                                 |
| `a/`      | `DescendAndMatch`      | `a/` matches; `a//x` matches, the globstar taking `/x` (§9.5) |
| `a/b`     | `DescendAndMatch`      |                                                               |

Under `dot = true` every path below matches, and the three are `DescendAll`, `DescendAllAndMatch` and `DescendAllAndMatch` (§15.5).

### 15.4 Negated patterns

A negated pattern returns `DescendAndMatch` when `d` itself matches and `Descend` otherwise. It never returns a covering result. `matches` is exact (§15.2), and the flags about "below" say only that something may match. In a union (§16.2) `matches` is the union's own answer for `d`, and a negated member contributes `may_match_below`.

*Remark.* `!P` usually means "everything except `P`", and a consumer must visit the whole tree to find it.

### 15.5 All-below

#### Definition

```
all_below(P, d) := ∀ s ∈ R.  (d = "" ? s : d · "/" · s) ∈ L(P)
R               := seg ( "/" seg )*        ; one or more segments
seg             := one or more non-separator bytes
```

Whether `d` itself matches plays no part.

*Remark.* A pattern that excludes files says nothing about a directory by matching it. `**/*.log` matches a directory named `foo.log` and not the file `foo.log/a.js` inside it. A consumer that skips a whole directory, such as a watcher applying an exclude list, needs to know that nothing below it escapes the pattern. That is what this flag states.

#### Guarantee

The flag is set only when `all_below(P, d)` holds (§15.2), so a consumer that skips a directory only on `matches_all_below` never hides a path the pattern does not match. Where the property is not proven within a fixed amount of work, the flag stays unset.

#### Precision

Under `dot = false` the flag is never set, because `**` does not match `d/.cache` and so no subtree is covered.

Under `dot = true` the flag is set when the ways in which `d` can match the start of the pattern, taken together, accept every path below through wildcards alone. `{a/*,a/*/**}` is `DescendAll` at `a`: one branch takes the paths of one segment, the other the longer ones. The wildcards count as follows:

- a `**` accepts any number of segments;
- a construct inside one segment counts when its wildcards alone take every non-empty name. `*`, `?*` and `{?,??*}` do, while `?`, `*.js` and a class do not.

Each construct is judged by itself. A subtree that only several constructs cover together may therefore get no covering result:

- Coverage through classes: `/p/dist/**/{a*,[!a]*}` takes every name, as one that starts with `a` or one that does not.
- Coverage by length across branches: `{**/?,**/??*}` takes every name, as a one-byte name or a longer one. It receives `DescendAndMatch` at `a`, while `**/{?,??*}`, one construct, receives `DescendAllAndMatch` there.

A union is judged as the brace of its members, so `["**/?", "**/??*"]` receives `DescendAndMatch` at `a` too.

#### Examples

All rows use `dot = true` unless marked.

| Pattern                      | Directory             | Result               | A path below that escapes |
| ---------------------------- | --------------------- | -------------------- | ------------------------- |
| `/p/dist/**`                 | `/p/dist`             | `DescendAll`         | none                      |
| `**/node_modules/**`         | `/p/node_modules`     | `DescendAll`         | none                      |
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
| `/p/dist/**` (`dot = false`) | `/p/dist`             | `Descend`            | `/p/dist/.cache`          |

### 15.6 Examples

| Pattern             | Directory                        | Result            | Reason                                     |
| ------------------- | -------------------------------- | ----------------- | ------------------------------------------ |
| `src/**/*.ts`       | `src`                            | `Descend`         | a `.ts` may lie below                      |
| `src/**/*.ts`       | `src/components`                 | `Descend`         |                                            |
| `src/**/*.ts`       | `tests`                          | `Pruned`          | not under `src`                            |
| `src/**/*.ts`       | `src/main.ts` (as a directory)   | `DescendAndMatch` | matches; `src/main.ts/x.ts` would match    |
| `src/components`    | `src`                            | `Descend`         |                                            |
| `src/`              | `src`                            | `Pruned`          | `src/` names `src` itself (§15.2)          |
| `src/components`    | `src/components`                 | `Match`           | exact; nothing continues below             |
| `src/components/**` | `src/components`                 | `Descend`         | `**` requires the `/` before it            |
| `src/components/**` | `src/components/a`               | `DescendAndMatch` |                                            |
| `{src,lib}/**`      | `src`                            | `Descend`         |                                            |
| `{src,lib}/**`      | `docs`                           | `Pruned`          |                                            |
| `**/*.ts`           | `any/dir`                        | `Descend`         | `**` allows any depth                      |

These are the results under `dot = false`. Under `dot = true` the rows whose pattern ends in `/**` and whose directory lies at or below that `/**` report the covering results. `src/components/**` gives `DescendAll` on `src/components` and `DescendAllAndMatch` on `src/components/a`, and `{src,lib}/**` gives `DescendAll` on `src` (§15.5).

## 16. Unions

### 16.1 Definition

A union is the disjunction of `N ≥ 1` patterns, compiled into one matcher:

```
L(union) = ⋃ᵢ L(Pᵢ)
```

A union answers the same questions as a pattern (`is_match`, `match_dir`, `static_prefixes`). Which member matched is not part of the answer. A union of no patterns is the error `EmptyPatternSet` (§6.1). A pattern given twice counts once. A union compiles whenever each of its members does, since the members share no limit (§6.2). An error one member raises identifies the member (§6.3).

The two treat a negated member differently. The Rust crate rejects it with `NegatedInUnion`, and the JS package accepts it. There a negated member contributes its complement to the disjunction, so `["src/**", "!**/*.test.ts"]` matches `lib/a.ts`, because the second member does. A `!` member never subtracts from the others. Include-and-exclude filtering belongs to a walker (WALKER_SPEC.md §4).

### 16.2 Directory matching of a union

```
matches(union, d)    := ∃ i. matches(Pᵢ, d)
may_below(union, d)  := ∃ i. may_below(Pᵢ, d)
all_below(union, d)  := all_below over L(union)        (§15.5)
```

A union reports `Pruned` only when every member does. A negated member, in the JS package, contributes its own `matches` and `may_below` (§15.4). All-below is a property of the union's language. One covering member suffices, and members that each cover a part cover together (`a/*` the children, `a/*/**` everything deeper).

## 17. Static Prefixes

`static_prefixes(P)` is the set of literal heads that the matches of `P` start with. A walker seeds its traversal from them (WALKER_SPEC.md §7).

The set is sound: every path in `L(P)` starts with one of its members, as the whole path or followed by a separator.

Each brace expansion of `P` (§10.1) gives one prefix: its literal head up to its last whole segment, without a trailing `/`. A prefix that a shorter one covers is removed. The set lists the prefixes in byte order, so those under one directory follow each other.

| Pattern             | Static prefixes                    |
| ------------------- | ---------------------------------- |
| `src/main.rs`       | `{ "src/main.rs" }`                |
| `src/lib/`          | `{ "src/lib" }`                    |
| `src/*.ts`          | `{ "src" }`                        |
| `src/**/*.ts`       | `{ "src" }`                        |
| `**/*.ts`           | `{ "" }`                           |
| `{src,test}/*.rs`   | `{ "src", "test" }`                |
| `{src,src/a}/*.rs`  | `{ "src" }`                        |
| `{src,lib}/main.rs` | `{ "lib/main.rs", "src/main.rs" }` |

- An expansion with no literal head gives the empty prefix `""`, which covers every other prefix. So does a negated pattern or member, whose matches may lie anywhere.
- A prefix is spelled as the pattern is. It keeps the pattern's case (a case-insensitive match may differ in case, §13) and has `/` for every separator (on Windows a matching path may hold `\`, §14.4).
- On Windows an escaped `\` matches nothing (§4.2). An expansion with one among the literal bytes it begins with gives no prefix, and a pattern whose expansions all do has an empty set. One after a wildcard or a class is not looked for: `src/*\\x` gives `{ "src" }`, which is still sound.
- Where the braces of a head are too many to follow within a fixed budget, the head ends at an earlier segment boundary. A shorter prefix is still sound.
- `split_prefix` cuts the pattern text instead, at one head without expanding braces (§4.7).

## Appendix A: Differences from Other Tools

| Behavior                                     | globstar                            | Bash                | picomatch                          | globset                        | fast-glob (npm)                   | fast-glob (crate)              | doublestar                                     |
| -------------------------------------------- | ----------------------------------- | ------------------- | ---------------------------------- | ------------------------------ | --------------------------------- | ------------------------------ | ---------------------------------------------- |
| `dot` default                                | `true` (matcher) / `false` (walker) | `false`             | `false`                            | `true` (no concept)            | `false`                           | `true` (no concept)            | `true` (`Glob`: `WithNoHidden()`)              |
| Case-insensitive                             | ASCII only, default `false`         | `shopt nocaseglob`  | `nocase` option                    | `case_insensitive` builder     | `caseSensitiveMatch: false`       | no                             | `WithCaseInsensitive()` (`Glob` only), Unicode |
| `**` must own a segment                      | enforced                            | yes                 | yes                                | yes (with `literal_separator`) | yes                               | yes                            | yes                                            |
| `a/**` matches `a`                           | no                                  | partly (lists `a/`) | yes (`strictSlashes`: no)          | no                             | partly (walker: no; matcher: yes) | no                             | yes                                            |
| `**` in braces judged per expansion (§10.5)  | yes                                 | yes (expands first) | no (branch-local `.*`)             | no                             | yes (expands first)               | no                             | partly (not `**{/a,b}`)                        |
| `**` in a single-branch brace `{**}` (§10.4) | a star                              | a star              | keeps globstar                     | a group; `**` acts as `*`      | keeps globstar                    | a group (= `**`)               | a group (= `**`)                               |
| `**/X` matches the absolute `/a/X` (§9.4)    | yes                                 | n/a                 | yes                                | yes                            | n/a (walker)                      | yes                            | yes                                            |
| Extglobs                                     | no (literal)                        | yes (`shopt`)       | yes                                | no                             | yes                               | no                             | no                                             |
| POSIX character classes                      | no                                  | yes                 | yes                                | yes                            | yes                               | no                             | no                                             |
| `[/]` inside a class (§8.2)                  | parse error                         | literal             | partly (`/` or the literal text)   | never matches                  | never matches                     | never matches                  | partly (`Match`: `/`; `Glob`: error)           |
| First `]` is a member (§8.5)                 | yes                                 | yes                 | yes                                | yes                            | yes                               | yes                            | no (error)                                     |
| `[!a]` same as `[^a]`                        | yes (both negate)                   | yes                 | no (only `[^a]`; yes with `posix`) | yes                            | yes                               | yes                            | yes                                            |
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
| Pattern                | The glob string, read as UTF-8 bytes (§2.1).                                                                     |
| Path                   | The byte string being matched (§2.1).                                                                            |
| `Seps`                 | The set of separator bytes in a path (§2.2). `/` is always a member.                                             |
| Segment                | A run of non-separator bytes between separators; a path is segments joined by single separators (§2.3).          |
| Segment start          | Position 0, or a position right after a separator (§2.3).                                                        |
| `L(P)`                 | The set of paths a pattern denotes under the options in force (§2.4).                                            |
| `split_prefix`         | A pattern cut before its first segment that is not literal: `negated`, `prefix` and `rest` (§4.7).               |
| Globstar               | A `**` that owns a whole segment (§9.1). Any other `**` is a star.                                               |
| Expansion              | One pattern obtained by choosing a branch in every brace (§10.1); a pattern denotes the union of its expansions. |
| Dot-protected position | A `.` at a segment start, under `dot = false` (§12). No wildcard consumes it.                                    |
| Wildcard               | `*`, `?`, `**` and a negated class: the constructs dot protection restricts (§12).                               |
| `match_dir` results    | `Match`, `Pruned`, `Descend`, `DescendAndMatch`, `DescendAll`, `DescendAllAndMatch` (§15).                       |
| All-below              | Every path below a directory matches (§15.5). The two covering results, `DescendAll…`, carry it (§15.1).         |
| Union                  | The disjunction of several patterns, compiled into one matcher (§16).                                            |
| Static prefixes        | Literal heads every match starts with, at a segment boundary (§17). Walkers seed from them.                      |
