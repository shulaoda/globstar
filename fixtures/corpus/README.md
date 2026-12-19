# Golden Test Corpus

This directory is the **executable form** of `references/spec/GLOB_SPEC.md`. Any
implementation claiming spec conformance must pass every test here.

## Files

Single-pattern `is_match` corpora, one topic each: `corpus.txt` (literals,
wildcards, globstars, braces, escapes, negation, dot, separators, real-world
patterns and engine routes), `corpus-class.txt`, `corpus-case.txt`,
`corpus-utf8.txt`, `corpus-absolute.txt`, `corpus-err.txt` (the parse errors
the others do not pin), plus the platform-gated `corpus-unix.txt` and
`corpus-windows.txt`.

Other surfaces: `corpus-dir.txt` (`match_dir`), `corpus-multi.txt` /
`corpus-multi-dir.txt` (unions).

Both runners, `crates/globstar/tests/corpus.rs` and
`packages/globstar/tests/corpus.mjs`, read every `.txt` here, so a new file needs
no list. Every `.txt` in `../ecosystem/js/` and `../ecosystem/rust/` runs too, on
every platform but Windows. No row here repeats another of its kind: same
pattern, path, answer and flags (`corpus.rs` checks).

## Format

Every corpus file shares the same simple TSV layout:

```
# Line comments start with `#`
# Blank lines are ignored

## group.name         ← section marker, descriptive only
PATTERN<TAB>PATH<TAB>EXPECTED[<TAB>FLAGS]
```

### Fields

- **PATTERN** (column 1): the glob string; in `corpus-multi*.txt` a JSON array of
  glob strings.
- **PATH** (column 2): the path being matched.
- **EXPECTED** (column 3): expected result.
  - `corpus.txt` / `corpus-*.txt`: `match` | `no-match`
  - `corpus-dir.txt` / `corpus-multi-dir.txt`: `pruned` | `descend` | `match` |
    `descend-match` | `descend-all` | `descend-all-match`
  - any of these files: `err:Kind` — the pattern must fail to compile with
    that `GlobError` kind (PATH is then usually `-`); `err:Kind@N` also pins
    the error's byte position `at`
- **FLAGS** (column 4, optional): `k=v[,k=v]` with keys `dot` and
  `case_insensitive`, values `true` or `false`, e.g. `dot=true`.

A row cannot begin with `#`, since such a line is a comment, and a comment
holds no tab: both runners stop at one that does.

Nothing is skipped. A row whose pattern fails to compile where it expects
an answer is a failure, and a short row, an unknown EXPECTED word or an
unknown flag stops the run, in both runners.

### Fields are written as they are

A PATTERN or PATH field holds its bytes as they are: a `\` in the file is
a `\` in the pattern, so `\*` is an escaped star. The only two bytes a
tab-separated line cannot hold are written as symbols: a tab is `⇥` and a
newline `⏎`.

**Empty fields**: two consecutive tabs denote the empty string. For
example, `*<TAB><TAB>match` is "pattern `*` matches the empty path".

### Default flags

When FLAGS is omitted, the matcher defaults apply: `dot = true` for the
`is_match` corpora, `corpus-multi.txt` among them, and `dot = false` for the
two dir corpora (the walker-layer default), case-sensitive everywhere.

## Provenance

A section that pins a rule of `GLOB_SPEC.md` cites its §, and one written for
an engine route names the route. Patterns from real projects sit in the
`real.world.*` sections of `corpus.txt`. The cases other glob libraries assert
in their own test suites, with where they differ from us, live in
[`../ecosystem/`](../ecosystem/README.md), so the spec corpus stays clean.

## Scope

If a bug is found in the implementation, add a regression row here
**first**, then fix the code — the corpus is a live document.
