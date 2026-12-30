# WALKER_SPEC: The Filesystem Walker

**Status.** This document defines the filesystem walker of globstar: the JS package `@globstar/walk` and the Rust crate `globstar-walk`. It is normative: where code, tests or other documents disagree with it, they are wrong. A change that alters what this document gives for input it accepted before is released only in a new minor version (`0.2.0`, `0.3.0`, …). The walker is built on the matcher of [GLOB_SPEC.md](./GLOB_SPEC.md), which defines the pattern language, matching and directory matching. This document defines what the walker adds.

**Conformance.** The executable form of this document is the two test suites, `packages/globstar-walk/tests/walk.mjs` and `crates/globstar-walk/tests/walk.rs`, and the fuzzer `scripts/fuzz-walk.mjs`. The fuzzer walks random trees with the package and the crate and checks each result against a reference written from this document. A behavior is specified only where this document states it or a test pins it.

**Conventions.** Every sentence states what the walker does. The package and the crate behave alike unless one of them is named. Options are written with their JS names, and the crate has the same words in snake case (`followSymlinks` is `follow_symlinks`). Paragraphs headed *Remark* and all examples are informative.

## Contents

1. [Scope](#1-scope)
2. [Model](#2-model)
3. [Options](#3-options)
4. [Pattern Preprocessing](#4-pattern-preprocessing)
5. [Symbolic Links](#5-symbolic-links)
6. [Traversal](#6-traversal)
7. [Seeding](#7-seeding)
8. [Output](#8-output)
9. [Errors](#9-errors)

- [Appendix A: Differences from Other Walkers](#appendix-a-differences-from-other-walkers)
- [Appendix B: Glossary](#appendix-b-glossary)

## 1. Scope

A walk returns the files below one directory that a list of patterns selects.

### 1.1 In scope

- The operations: an asynchronous and a synchronous one in the package, and an iterator in the crate (§2.1).
- The options (§3).
- Pattern preprocessing: the routing of patterns by their leading `!`s, and the normalization of each pattern to the spelling of walked paths (§4).
- Symbolic links: which ones are read through to their targets, and how cycles end (§5).
- Traversal and seeding, driven by the matcher's `match_dir` and `static_prefixes` (GLOB_SPEC §15, §17; here §6, §7).
- The output: files only, as paths relative to the base directory or absolute ones (§8).
- The errors: an invalid pattern and an I/O failure (§9).

### 1.2 Out of scope

- The pattern language and its semantics (GLOB_SPEC.md).
- Gitignore-style re-inclusion, where a later rule cancels an earlier one.
- Filters on file contents.
- Watching for changes.

## 2. Model

### 2.1 Operations

| Operation                                | Where      | Result                                          |
| ---------------------------------------- | ---------- | ----------------------------------------------- |
| `glob(patterns, options)`                | JS package | a promise of an array of paths                  |
| `globSync(patterns, options)`            | JS package | an array of paths                               |
| `Walk::new(pattern, options)`            | Rust crate | an iterator that yields one `DirEntry` per file |
| `Walk::from_patterns(patterns, options)` | Rust crate | the same, for a list of patterns                |

The operations take the same patterns (§4.1) and options (§3) and follow the same rules, so they select the same files. They differ in four things:

- the order in which directories are read (§6.2, §6.3);
- the order of the result (§8.4);
- the form of the result (§8.3);
- the way an error is delivered (§9.1).

This document says that a walk *raises* an error. §9.1 says what that means for each operation.

### 2.2 The base directory

Every walk has a base directory. It is written `cwd`, after the option that gives it (§3.1). The patterns are relative to it, and the traversal starts from it.

`cwd` is resolved to an absolute path once, before any directory is read, by text alone:

- A relative `cwd` is taken from the process's working directory. The empty string is that directory itself.
- `.` and `..` segments are removed without consulting the filesystem. `jump/..` is the directory that holds `jump`, even when `jump` is a link.
- No link is resolved.

A later change of the process's working directory does not affect the walk. When the working directory cannot be read, as can happen after it was removed, a relative `cwd` cannot be resolved, and the walk raises `Io` with `cwd` as given (§9.3).

The resolved `cwd` is then validated. It has to exist and to be a directory. A `cwd` that is missing, is not a directory or cannot be checked raises `Io` with the resolved `cwd` as the path (§9.3). A mistyped `cwd` therefore fails rather than produce an empty result.

The validation follows links, whatever `followSymlinks` is. A `cwd` that is a link to a directory is walked, and its paths keep the link's own spelling.

### 2.3 Entries and relative paths

Reading a directory gives its *listing*: the name and the type of each *entry* in it. An entry is one of four things:

- a file;
- a directory;
- a symbolic link, which the listing reports as a link, without looking at its target (§5);
- a special file: a FIFO, a socket or a device.

An entry's *relative path* is the names on the way from `cwd` down to it, joined with `/` on every platform. The file `a.ts` in the directory `src` of `cwd` has the relative path `src/a.ts`. The relative path of `cwd` itself is empty.

Patterns are matched against relative paths. A relative path goes through the names of the links the walk passes, never through their targets.

Two system calls give a type outside a listing. `lstat` gives the type of an entry itself. `stat` follows symbolic links and gives the type of the target.

### 2.4 A walk in steps

1. The options are checked (§3.1).
2. The patterns are preprocessed into two sets, the *positive set* and the *ignore set*. Each set is compiled into one matcher: `positive` and `ignore` (§4).
3. `cwd` is resolved and validated (§2.2).
4. The tree below `cwd` is traversed. Every entry of every directory read is judged by one rule (§6.1). A file is returned when `positive` matches its relative path and `ignore` does not (§3.2). A directory is read when something below it may be returned. Unless `caseInsensitive` is on, the traversal starts at the directories the patterns name literally instead of at `cwd` (§7).
5. The files are returned as paths relative to `cwd`, or as absolute paths (§8).

Steps 1 to 3 read no directory, and an error in them ends the walk (§9).

In the package, one call runs every step. In the crate, building the walk runs steps 1 and 2 and resolves `cwd`. The first call of the iterator validates `cwd` and begins step 4.

## 3. Options

### 3.1 Surface

| Option            | Crate field        | Type                       | Default | Meaning                                                   |
| ----------------- | ------------------ | -------------------------- | ------- | --------------------------------------------------------- |
| `cwd`             | `cwd`              | string                     | `"."`   | the base directory (§2.2)                                 |
| `dot`             | `dot`              | boolean                    | `false` | whether a wildcard matches a leading `.` (GLOB_SPEC §3.1) |
| `caseInsensitive` | `case_insensitive` | boolean                    | `false` | case folding (GLOB_SPEC §3.2)                             |
| `followSymlinks`  | `follow_symlinks`  | boolean                    | `true`  | whether every symbolic link is read through (§5.1)        |
| `ignore`          | `ignore`           | string or array of strings | `[]`    | patterns for the files to leave out (§3.2)                |
| `absolute`        | none               | boolean                    | `false` | absolute paths in the result (§8.2)                       |

- `caseInsensitive` goes to every matcher the walk compiles, `ignore` included. `dot` goes to `positive` only, and `ignore` is compiled with `dot` on (§4.4).
- The walker's default for `dot` is `false`, and the matcher's is `true` (GLOB_SPEC §3). Under `false`, `**/*` does not read `.git`. It is the one default that differs between the two.
- With `caseInsensitive: true` the walk does not seed. Without it, a literal head of a pattern meets the filesystem's own case rules. §7.3 states both.
- A bare string as `ignore` is a list of one entry.
- The crate has no `absolute`. Each `DirEntry` carries both paths (§8.3).

*Remark.* The defaults for `dot` differ because hiding dot-led names is a filesystem convention and not a property of the pattern language.

In the crate the options are the struct `WalkOptions`, where `cwd` is a path and `ignore` a list of strings. A path given in place of the options is `cwd`, with every other option at its default.

The package checks the options value before anything else:

- An options value of `null` or `undefined` means every default.
- An option whose value is `undefined` has its default.
- Only the object's own keys are read.

It raises a `TypeError` for:

- an options value that is an array or not an object;
- an own enumerable key outside the six above, whatever its value;
- a non-boolean `dot`, `caseInsensitive`, `followSymlinks` or `absolute`;
- a non-string `cwd`;
- an `ignore` that is neither a string nor an array of strings;
- an `ignore` entry that holds a lone surrogate (§4.1).

### 3.2 Ignoring

The ignore set holds the patterns that the `!` split sends to it (§4.2) and the entries of the `ignore` option. Its members are the *ignore patterns*. An ignore pattern leaves out the files it matches, and it is tried on files only, as a positive pattern is:

- A file is *ignored* when `ignore` matches its relative path. An ignored file is not returned.
- A directory is never ignored. The walk skips one when nothing below it could be returned (§6.1), which saves reading and changes no result.

So a file that the walk can reach, through directories and the links it enters (§5), is returned if and only if `positive` matches its relative path and `ignore` does not. The result is the same as testing the relative path of each such file against the two matchers, one file at a time.

The rest follows from this rule:

- No pattern brings an ignored file back, and the order of the patterns does not matter.
- A pattern leaves out what it matches and nothing more. `dist` leaves out a file named `dist`, and none of the files in a directory `dist`. `**/*.log` leaves out the files whose names end in `.log`, and not the files in a directory named `old.log`. With `ignore: ["dist"]`, the pattern `dist/a.js` returns `dist/a.js`.
- `dist/*` leaves out the files directly in `dist`, and `dist/sub/b.js` stays.
- `dist/**` leaves out every file below `dist`, whatever its name, and the walk does not read the directory. `dist/` is read as `dist/**` (§4.3).
- The wildcards of an ignore pattern match dot-led names under either `dot` (§4.4). Under `dot: false`, `ignore: ["**/*.yml"]` takes `.github/ci.yml`, which the pattern `.github/*.yml` names, and `dist/**` takes `dist/.cache/x`.
- Like every pattern, an ignore pattern is anchored at `cwd`. `dist/**` is the `dist` in `cwd`, and `**/dist/**` is one at any depth.
- The path is the one the walk reaches the file by (§2.3). `**/dist/**` leaves out `out/dist/a.js` below a link `out`. It does not leave out `d2/a.js` below a link `d2` to a directory named `dist`. One file can thus be ignored on one path and returned on another.
- A link that is not read through is returned like a file (§8.1), and is ignored like one, by its own path. `**/dist/**` does not match the path `dist`, so with `followSymlinks: false` it does not leave out a link named `dist`.
- Being ignored depends on the path alone, not on where the traversal starts (§7).

An entry of the `ignore` option is a pattern for what to leave out, and it cannot start with `!` (§4.2).

### 3.3 No other options

The walker has these options and no others. There is no switch for directories in the output (§8.1), and none to silence or collect errors (§9). The package has none that returns objects with file types either: its result is strings (§8.3).

## 4. Pattern Preprocessing

Preprocessing turns the patterns of the input and the entries of the `ignore` option into the positive set and the ignore set, and compiles the two.

### 4.1 Input

The patterns are one string or a list of strings. One string is a list of one.

- The package takes a string or any iterable of strings, such as an array or a set, and reads it once. Anything else in the place of a pattern, such as a number or a `String` object, is a `TypeError`.
- The crate takes one string in `Walk::new` and any iterator of strings in `Walk::from_patterns`.

A JS string that holds a lone surrogate is not a pattern (GLOB_SPEC §2.1). The package refuses it with a `TypeError` as it reads it: a pattern of the input right after its type, and an `ignore` entry with the options (§3.1).

Each pattern and each `ignore` entry is first checked for length as written (§9.2).

### 4.2 The `!` split

Each pattern of the input is routed by its leading run of `!`:

1. The `!`s at the very start are counted and removed. What is left is the *body*.
2. The body is normalized (§4.3). `!./x` therefore reads as `!x`. A pattern whose body normalizes to nothing (`!.`, `!d/..`) is dropped.
3. A body that starts with `!` after normalization gets it escaped. Only the `!`s at the very start count, so the `!` of `./!x` is part of a name, and the body is `\!x`.
4. An odd count sends the body to the ignore set, and an even count to the positive set. This is the parity rule of GLOB_SPEC §11.1.

| Input           | `!` count | Body           | Set      |
| --------------- | --------- | -------------- | -------- |
| `src/**/*.ts`   | 0         | `src/**/*.ts`  | positive |
| `!**/*.test.ts` | 1         | `**/*.test.ts` | ignore   |
| `!!**/*.ts`     | 2         | `**/*.ts`      | positive |
| `!!!**/*.ts`    | 3         | `**/*.ts`      | ignore   |
| `!./dist/**`    | 1         | `dist/**`      | ignore   |
| `./!x`          | 0         | `\!x`          | positive |

So `["src/**/*.ts", "!**/*.test.ts"]` is equivalent to `["src/**/*.ts"]` with `ignore: ["**/*.test.ts"]`.

The entries of the `ignore` option are not split. Each one goes to the ignore set:

- An entry that starts with `!` as written is refused with `InvalidPattern` (§9.2).
- A `!` that normalization brings to the front, as in `./!x`, is part of the name and is escaped, as in step 3.

A file name that starts with `!` is written escaped, `\!foo` or `[\!]foo` (GLOB_SPEC §11.3), in a pattern and in an `ignore` entry alike.

*Remark.* As a whole-pattern negation (GLOB_SPEC §11.1), an `ignore` entry `!x` would ignore everything except `x`, which is never what an ignore list means.

### 4.3 Normalization

Every body (§4.2) and every `ignore` entry is normalized before it is compiled, so that patterns are spelled as relative paths are (§2.3). Normalization reads the text as segments between `/`s:

- An empty segment is removed, so a run of `/` collapses to one. `a//b/*` becomes `a/b/*`.
- A `.` segment is removed, since a listing never yields `.`. `./src/**` becomes `src/**`, `a/./b` becomes `a/b`, and `d/.` becomes `d`.
- A `..` segment is removed together with the segment before it, by text alone, as in `cwd` (§2.2). `src/../*.js` becomes `*.js`, and `a/b/..` becomes `a`. No link is followed for this, so `link/../x` is `x` wherever `link` points.
- A text that ends in `/` names a directory, and is read as every file below it: the directory's path, then `/**`. `d/` becomes `d/**`, `*/` becomes `*/**`, and `a/b/../` becomes `a/**`. When the directory is `cwd`, as in `./`, the result is `**`.
- A text with no segment left that does not end in `/` (`.`, `d/..`) selects nothing, and the pattern or entry is dropped.

The empty pattern is not dropped. It goes to the matcher, which refuses it (`Empty`, GLOB_SPEC §6.1), and so does a pattern that is nothing but `!`s.

Only whole segments of the text are rewritten:

- An escaped form is untouched. `\.\.` names a `..`, which no listing yields.
- A name that holds dots (`..x`, `...`) is a name.
- A `.` or a `..` that only a brace expansion produces is not a segment of the text. It stays as written, and the expansion that holds it matches no walked path. In `{a/..,b}/x` the text segments are `{a`, `..,b}` and `x`, so the pattern returns `b/x` alone.
- An empty segment that only a brace expansion produces stays as well. Before another segment it matches no walked path: `a/{b,}/c` holds `a//c`. At the end it is a trailing `/` that the text does not show, so it is not read as `/**`: `dist/{,x}` holds `dist/`, which matches no file.

*Remark.* A `/` in a pattern is always a separator, since `\/` is an error (GLOB_SPEC §4.2). Splitting the text at every `/` is therefore exact.

Patterns are scoped to `cwd`. A form that would point elsewhere, or nowhere certain, is refused with `InvalidPattern` (§9.2). The test reads a pattern after its leading `!`s, and an `ignore` entry whole:

| Refused                                                                    | Examples                               |
| -------------------------------------------------------------------------- | -------------------------------------- |
| a text that starts with `/`                                                | `/x`, `!/x`                            |
| a `..` with no segment before it to take back                              | `../x`, `src/../../x`                  |
| a `..` after a segment that holds `*`, `?`, `[`, `]`, `{`, `}`, `,` or `\` | `*/../x`, `{a,b}/../x`, `{a/b,c/../d}` |

*Remark.* A leading `/` has two common readings, the base directory itself and the root of the filesystem, and the walker takes neither. A `..` with nothing before it would go above `cwd`. A caller who wants to walk `/etc`, or the directory above, passes it as `cwd`. After a segment with a wildcard, the directory a `..` leaves depends on what the segment matched. A `,` can divide the segment between two branches of a brace: in `{a/b,c/../d}` the segment before the `..` is `b,c`, the end of one branch and the start of the next.

### 4.4 Compilation

The two sets are compiled, each as one union (GLOB_SPEC §16), under the walk's `caseInsensitive`:

- `positive` is the positive set, under the walk's `dot`.
- `ignore` is the ignore set, with `dot` on: the patterns that the split sent to it, in input order, then the entries of the `ignore` option. There is no `ignore` matcher when the set is empty.

*Remark.* `dot: false` keeps the wildcards that pick files away from dot-led names. A pattern that leaves files out has no such reason. Compiled under `dot: false`, `**/*.yml` would keep `.github/ci.yml` whenever another pattern names it.

When the positive set is empty, the walk returns nothing and reads no directory. This is the case for an empty list, and for one whose patterns all went to the ignore set or were dropped. The ignore set is still compiled and `cwd` still validated, so their errors are raised.

When a member does not compile, the walk raises `InvalidPattern` (§9.2). The error names the member as the caller wrote it: `!src/[z-a]`, not the body `src/[z-a]`. When preprocessing changed the member, the reason ends with the text that was compiled, as in `(read as 'src/[z-a]')`. The matcher's offsets count in that text.

## 5. Symbolic Links

A symbolic link stands for its target or for itself:

- A link that is *read through* stands for its target. It has the target's type under its own name: a link to a file is a file, and a link to a directory is a directory, whose entries the walk reads.
- Any other link stands for itself. It is a non-directory: it is returned like a file when `positive` matches it, whatever it points to. Nothing below it is read, unless the walk *enters* it: the directory it leads to is then read as well.

On Windows a junction is a link in this sense.

### 5.1 Which links are read through

- With `followSymlinks: true`, the default, every link is read through.
- With `followSymlinks: false`, no link is read through. A link is entered only when its relative path is a named path (§5.2) and it leads to a directory.

An entry is judged when its directory is read. A directory that is replaced by a link after that is still read, through the link. `followSymlinks: false` is therefore no protection against a tree that changes during the walk.

### 5.2 Named paths

The *named paths* are the paths that a positive pattern goes on below. Each expansion of the pattern (GLOB_SPEC §10.1) names every directory on the way to its static prefix (GLOB_SPEC §17), and the prefix itself unless the expansion ends there.

| Pattern                    | Named paths                                                 |
| -------------------------- | ----------------------------------------------------------- |
| `node_modules/foo/dist/**` | `node_modules`, `node_modules/foo`, `node_modules/foo/dist` |
| `{src,test}/*.ts`          | `src`, `test`                                               |
| `dist/{*,js/*}`            | `dist`, `dist/js`                                           |
| `dist/`                    | `dist`                                                      |
| `dist/a.js`                | `dist`                                                      |
| `**/*.js`                  | none                                                        |

- Each pattern counts alone. `dist/**` names `dist` whatever the other patterns are, also beside `**/*.md`.
- Only the positive set names paths. An ignore pattern names none.
- A relative path is named when it matches a named path as a literal under the walk's options. With `caseInsensitive: true`, `DIST/**` names `dist`.
- A pattern with too many expansions to list names shorter paths, as its static prefixes are shorter (GLOB_SPEC §17).
- A pattern does not name the path it ends at. With `followSymlinks: false`, the pattern `dist` returns a link `dist` as itself, as `*` does, and the walk does not enter it.
- `dist/*` enters the link `dist` and does not return it, since it does not match the path `dist`. The patterns `dist` and `dist/*` together return the link and the files directly below it.

*Remark.* A pattern that goes on below a link asks for what is behind it. `node_modules/foo/dist/**` goes through the link `node_modules/foo`, as a pnpm project has it.

### 5.3 The target

A link that is read through is typed by `stat`, with three outcomes:

| The `stat`                                                            | The link                                 |
| --------------------------------------------------------------------- | ---------------------------------------- |
| succeeds                                                              | has the type of its target               |
| *finds nothing there*: it fails with ENOENT, ENOTDIR, ELOOP or EINVAL | is dangling or looping, and is skipped   |
| fails in any other way, such as EACCES                                | raises `Io`, which names the link (§9.3) |

On Windows, a target whose name cannot exist (ERROR_INVALID_NAME, ERROR_BAD_PATHNAME) counts as ENOENT.

A path that runs through more links than the system resolves (32 on macOS, 40 on Linux) fails with ELOOP as well, so a chain of links read through ends there. With fifty directories in a ring, each holding `f` and a link to the next, `d0/**/f` returns 33 files on macOS.

A link that could neither be returned nor lead to a file is skipped without a `stat`. Its target is never looked at, so it raises no error. This is a link that the walk would not return as a file, since `positive` does not match its relative path or `ignore` does, and would not enter as a directory either:

- nothing can match below it: `may_match_below` of `positive.match_dir` is false there (GLOB_SPEC §15);
- or everything below it is ignored: `matches_all_below` of `ignore.match_dir` is true there (§3.2).

*Remark.* Any failure but "nothing there" is raised because the target may be a file the walk should return.

With `followSymlinks: false`, a link on a named path is resolved by `stat` as well, unless everything below it is ignored. It is entered when its target is a directory. It is left as itself when the target is anything else or the `stat` finds nothing there, and any other failure raises `Io`. The target of every other link is never looked at.

### 5.4 Cycles

Links that the walk enters can lead back to a directory it is already in. The walker ends such a cycle by the identity of the links' targets.

The *route* to a directory is the list of the links the walk entered on its way there from `cwd`, each with the identity of its target. A link to a directory is not entered when its target is the target of a link already on the route. Only that descent is cut, and the walk goes on. Whether the link is returned does not change: one that is read through stands for a directory and is not (§8.1).

A directory that the walk reached without a link is not on the route. A link back to a directory above it is therefore entered once, and cut where the walk meets it again. With a link `loop` to `.` in `cwd`, `**/f` returns `f` and `loop/f`.

The identity of a target:

- On Unix it is the target's device and inode numbers, as the `stat` of §5.3 reports them. A hit is confirmed by comparing the real paths of the two links, since some filesystems report inode numbers that are not unique. A walk without a hit resolves no real path.
- On Windows a `stat` carries no such identity. The identity is the link's real path, in the on-disk spelling, so `../A` and `../a` on a case-insensitive disk are one directory.
- When the real path of the link being judged is needed and cannot be found, the link is not entered.

Returned paths keep the link's own path. A real path is never put into the output.

*Remark.* The cycle rule bounds each route down, not the walk. A directory that links reach by several routes is read once per route, and each route yields paths of its own, so links that lead the same way more than once multiply the work. Fifteen directories, each but the last holding two links to the next, give `**/f` 32,767 paths from the first. One link is enough: twelve nested directories, each holding a link `up` to `..`, take 242,773 directory reads, and each level more multiplies them by about 2.6. Directories that link to each other, as packages in a workspace may, grow faster: six side by side, each holding a link to each of the others, give `**/f` 9,786 paths, and seven give 82,201. A tree that others control is walked with `followSymlinks: false`, under which only the links on named paths are entered and none below them, so the work is bounded by the tree and the patterns. Such a link can still lead out of `cwd`.

## 6. Traversal

The traversal reads directories and judges each of their entries.

A *frame* is a directory to read. It holds the directory's absolute path (§6.4), its relative path (§2.3) and its route (§5.4). The frame of `cwd` has an empty relative path and an empty route.

A walk from `cwd` starts with the frame of `cwd` alone. The walker starts with the *seed frames* instead. Seeding (§7) picks them at or below `cwd`, so that fewer directories are read and the result stays that of a walk from `cwd`. Each frame is read once, and its entries are judged by the rule of §6.1, which adds the child frames.

### 6.1 The per-entry rule

Each entry of a frame's listing is judged by the steps below, in order. The entry's relative path is the frame's, then a `/` unless the frame's is empty, then the entry's name.

1. **Name.** An entry whose name is not valid UTF-8 is skipped, because no string names it. The test is made on the name's bytes. A lossy decoding puts U+FFFD in place of the bad bytes, and the string it gives can be the name of another entry of the directory. No entry is judged under the name of another. On Windows the same holds for a name with a lone surrogate.
2. **Link.** A link that is read through (§5.1) is resolved as §5.3 says: it is skipped, or it raises `Io`, or it takes its target's type. Any other link stays a link, and §5.3 says whether the walk enters it or raises `Io`.
3. **Special file.** A special file is skipped (§8.1).
4. **File.** A file, or a link that step 2 left a link, is returned when `positive` matches its relative path and `ignore` does not (§3.2).
5. **Directory.** A directory is not returned. It gives a child frame, as a link that the walk enters does, unless one of these holds:
   - nothing below it can match: `may_match_below` of `positive.match_dir` on its relative path is false (GLOB_SPEC §15);
   - everything below it is ignored: `matches_all_below` of `ignore.match_dir` on its relative path is true (§3.2);
   - it is a link that closes a cycle (§5.4).

   The child frame's route is the frame's, plus the entry when it is a link.

### 6.2 One directory at a time

`globSync` and the crate's iterator read one directory at a time, depth first. They take the seed frames in order. After a directory they read its child frames, in the order its listing gave them, each with its whole subtree before the next.

- `globSync` reads a listing whole. An `Io` error ends it, and the paths gathered so far are discarded.
- The iterator judges entries one by one and yields each file as it is judged, so a caller that stops early causes no further read. It yields an `Io` error in its place and goes on with the next entry or directory.

### 6.3 Several directories at once

`glob` submits every seed frame for reading at once, and every child frame as soon as it is found, so reads overlap. The promise resolves with the result when every read has completed. The first `Io` error rejects it. A read that completes after that does not reject again, starts no further read and does not change the result.

### 6.4 Path joining

A child's absolute path is its directory's absolute path, the platform's separator and the child's name. The separator is `/`, and `\` on Windows. None is inserted after a path that already ends in one, such as `/` or a drive root `C:\`.

Nothing else is joined or normalized. The resolved `cwd` keeps its own form (`C:\proj` on Windows), and only names from listings and prefix segments that passed step 1 of §7.1 are appended to it. A file's absolute path is therefore its relative path (§8.2) resolved against `cwd`, as Node's `path.resolve(cwd, relative)` gives it.

*Remark.* Win32 reads `/` as a separator too, but not under a verbatim `cwd` (`\\?\C:\proj`). One separator throughout also lets a path be compared with what `path.resolve` and `path.join` return.

## 7. Seeding

The walker starts its traversal at the static prefixes of `positive` (GLOB_SPEC §17) instead of at `cwd`, so that directories no expansion can reach are never read.

| Patterns           | Static prefixes | The walk starts                               |
| ------------------ | --------------- | --------------------------------------------- |
| `src/**/*.ts`      | `src`           | in `src`                                      |
| `{src,test}/*.rs`  | `src`, `test`   | in `src` and in `test`                        |
| `src/main.rs`      | `src/main.rs`   | at the file, and reads no directory           |
| `**/*.ts`          | the empty one   | in `cwd`                                      |
| `src/*`, `**/*.md` | the empty one   | in `cwd`: the empty prefix covers every other |

With `caseInsensitive: true` the walk starts in `cwd`, whatever the prefixes are (§7.3).

### 7.1 Reaching a prefix

A prefix is reached the way a walk from `cwd` reaches it, segment by segment. Each segment is judged by the per-entry rule (§6.1) as if it were the only entry of its directory. Every rule of the walk therefore holds for a seed as well: ignoring, special files, links and their cycles.

The empty prefix gives the frame of `cwd`. For every other prefix:

1. The prefix is split at `/`. It is dropped when a segment is empty, `.` or `..`. A listing yields none of these, so no walk from `cwd` reaches such a path, and a `..` would leave `cwd`. A brace branch that starts with `/` gives such a prefix: `{a,/b}/*` has the prefixes `/b` and `a`, and `/b` is dropped.
2. The segments are taken in turn from `cwd` down, each in the frame of its directory:
   1. **Spelling.** A segment of one of the two kinds below has to appear in the directory's listing as written. Otherwise the prefix is dropped. When the directory cannot be listed, the segment passes.
   2. **Type.** The segment is `lstat`ed. When nothing can be there, the prefix is dropped without an error. Any other failure raises `Io` (§9.4). `{a,b}/foo` returns `a/foo` when only `a` exists.
   3. **Rule.** The entry is judged by §6.1, with the `lstat`'s type in place of the listing's. A segment before the last has to give a child frame, from which the next segment goes on. Otherwise the prefix is dropped, as a walk from `cwd` would not enter there. The last segment gives the seed: a file that is returned, called a *seed file*, or a child frame, called a *seed frame*, or nothing.

Two kinds of segment are tested against the listing:

- A segment with a non-ASCII byte. On a filesystem that ignores Unicode normalization, an NFC spelling opens a name stored as NFD.
- On Windows, a segment that Win32 reads as another name: one that ends in `.` or a space, a device name (`NUL`, `com1`, `con.txt`), one that holds a `:`, and one that holds a `~`, which NTFS can open as the 8.3 short name of a long one (`NODE_M~1` opens `node_modules`).

Any other segment is opened as spelled, and what that opens is the filesystem's decision (§7.3).

*Remark.* A segment of these kinds can open an entry of another name. A walk from `cwd` compares names as listed and never matches such a spelling, so a seed does not either.

The prefixes come in byte order, so those under one directory follow each other, and a segment that several prefixes share is judged once. The crate therefore yields one error for a segment that fails, however many prefixes go through it.

### 7.2 Compared with a walk from `cwd`

Seeding skips work. It returns what a walk from `cwd` returns, with two exceptions. Both come from one difference: a seed opens the path a pattern spells, and a walk from `cwd` lists every directory on the way and matches the names.

- Case: under `caseInsensitive: false`, a prefix reaches what its spelling opens, which is not always what the matcher accepts (§7.3).
- Permissions and path length let one of the two see what the other does not (§9.4).

Seed files and seed frames keep the order of the prefixes.

The crate seeds at the first call of the iterator, not when the walk is built.

### 7.3 Case

A spelling opens one name at most, and a matcher under `caseInsensitive: true` accepts every spelling. So a walk with `caseInsensitive: true` does not seed. It starts in `cwd`, as if every pattern had the empty prefix, and every name it judges comes from a listing. It returns what a walk from `cwd` returns, on any filesystem, and each path is spelled as its directory lists it. With the file `SRC/a.rs`, `src/*.rs` returns `SRC/a.rs`, and `{src,SRC}/*.rs` returns it once. A directory on the way that cannot be listed raises `Io`, as in any walk from `cwd` (§9.4).

*Remark.* A seed that found every spelling would list each directory on the way to its prefix and compare the names folded. That is what a walk from `cwd` does.

With `caseInsensitive: false`, a prefix is opened as the pattern spells it. A case-sensitive filesystem opens that exact name only, which is what the matcher accepts. A case-insensitive filesystem opens the name through its own folding:

- A prefix spelled `src` reaches a directory `SRC`, and the returned paths carry the pattern's spelling. So a pattern with a literal head returns paths that the matcher would reject against the directory's spelling, and prefixes that differ only in case (`{src,SRC,Src}/*`) return the same file once per spelling. A caller who needs exact case begins the pattern with a class (`[S]RC/*`), which leaves no literal prefix.
- An ignore pattern does not hold against a pattern that spells its literal head in another case. `.GIT/config` reaches `.git/config` past `**/.git/**`. A caller whose ignore list must hold against patterns from others walks with `caseInsensitive: true`.

With the file `SRC/a.rs`, and `.git/config` under the ignore entry `**/.git/**`:

| Pattern          | `caseInsensitive: true` | `false`, case-sensitive filesystem | `false`, case-insensitive filesystem |
| ---------------- | ----------------------- | ---------------------------------- | ------------------------------------ |
| `src/*.rs`       | `SRC/a.rs`              | nothing                            | `src/a.rs`                           |
| `{src,SRC}/*.rs` | `SRC/a.rs`              | `SRC/a.rs`                         | `SRC/a.rs` and `src/a.rs`            |
| `*/a.rs`         | `SRC/a.rs`              | `SRC/a.rs`                         | `SRC/a.rs`                           |
| `.GIT/config`    | nothing                 | nothing                            | `.GIT/config`                        |

## 8. Output

### 8.1 Files only

A walk returns files and nothing else:

- A directory is never returned, even when a pattern matches it in the matcher's sense.
- A special file is never returned.
- A link that is read through is what its target is (§5): a file, a directory or a special file. One that leads nowhere is not returned.
- A link that is not read through is returned like a file when `positive` matches it. With `followSymlinks: false` the result can therefore hold a link to a directory or a dangling link.

### 8.2 Path form

Each path is the file's relative path (§2.3): the text the patterns matched, with `/` on every platform. It is never empty, and it never begins with `./` or `../`, since no pattern and no prefix leaves `cwd` by name (§4.3, §7.1).

No path is returned twice. One file can be returned under several paths: through links (§5.4), and under `caseInsensitive: false` through prefixes that differ in case (§7.3).

With `absolute: true`, the package returns each file's absolute path instead (§6.4).

### 8.3 Result

- `glob` and `globSync` return a new array of strings, one per file.
- The crate's iterator yields one `DirEntry` per file. It carries the file's absolute path (§6.4), its relative path (§8.2), its type and its depth. The type is the target's for a link that was read through, and a link for any other link. The depth is the number of names in the relative path, so a file directly in `cwd` has depth 1.

### 8.4 Order

- The seed files come first, in the order of their prefixes (§7.2).
- `globSync` and the crate's iterator then return each seed frame's subtree, depth first (§6.2). Within a directory the files come first, in the order of its listing, and then its subdirectories in that order.
- `glob` returns the files of one directory in the order of its listing. The order across directories is unspecified.
- The order of a listing is the one the directory read gives. It is unspecified, and the package and the crate can list one directory in different orders. A caller who needs a fixed order sorts the result.

The crate's iterator yields an `Io` error at its place in this order (§9.1).

## 9. Errors

### 9.1 Kinds

A walk raises one of two errors:

| Kind             | Raised when                                     | Fields                                     |
| ---------------- | ----------------------------------------------- | ------------------------------------------ |
| `InvalidPattern` | a pattern or `ignore` entry is not valid (§9.2) | `pattern`, `reason` and, for some, a cause |
| `Io`             | a path cannot be read (§9.3)                    | `path` and a cause                         |

The cause is the underlying error. It is the field `cause` in the package and `source` in the crate.

Each operation delivers an error in its own way:

| Operation          | `InvalidPattern`        | `Io`                                                     |
| ------------------ | ----------------------- | -------------------------------------------------------- |
| `globSync`         | throws                  | throws at the first one, and returns no partial result   |
| `glob`             | rejects its promise     | rejects its promise at the first one                     |
| the crate's `Walk` | building the walk fails | the iterator yields it as one item, and the walk goes on |

Two `Io` errors are different in the crate. When `cwd` cannot be resolved (§2.2), building the walk fails. When `cwd` fails its validation, the error is the iterator's only item.

In the package, an argument of the wrong type is not a walker error but a `TypeError` (§3.1, §4.1). `globSync` throws it, and `glob` rejects its promise with it.

### 9.2 `InvalidPattern`

Raised before `cwd` is resolved and before any directory is read. `pattern` is the pattern or `ignore` entry as written, and `reason` says what is wrong:

| Case                                            | `reason`                                            | Cause                              |
| ----------------------------------------------- | --------------------------------------------------- | ---------------------------------- |
| too long as written (below)                     | the message of the cause                            | the matcher's `TooLong`            |
| starts with `/` (§4.3)                          | ``cannot start with `/` ``                          | none                               |
| a `..` goes above `cwd` (§4.3)                  | ``cannot go above `cwd` ``                          | none                               |
| a `..` follows a segment with a wildcard (§4.3) | `` `..` must follow a name without wildcards ``     | none                               |
| an `ignore` entry starts with `!` (§4.2)        | ``ignore entries cannot start with `!` ``           | none                               |
| does not compile (§4.4)                         | the message of the cause, then the text read (§4.4) | the matcher's error (GLOB_SPEC §6) |

**Length.** A pattern or `ignore` entry longer than 65,536 bytes of UTF-8 as written is refused before the split of §4.2 and the normalization of §4.3, which could hide its length: `./` repeated 50,000 times and then `x` normalizes to `x`. The text read is held to the same limit, since a trailing `/` reads as `/**` (§4.3): `a` repeated 65,535 times and then `/` is refused. The `pattern` field holds the first 64 characters of the written text followed by `…`. Every pattern an error quotes is therefore within the limit.

**Order.** When several patterns are invalid, the error is the first that this sequence meets:

1. Each pattern of the input, in order: its length, then the refusals of §4.3.
2. Each `ignore` entry, in order: its length, a leading `!`, then the refusals of §4.3.
3. The positive set: its first member that does not compile.
4. The ignore set: its first member that does not compile.

The package's `TypeError`s for the patterns of the input (§4.1) come at their place in step 1, before the length: a value that is not a string, and a string that holds a lone surrogate. Those for `ignore` entries come with the options, before step 1 (§3.1).

### 9.3 `Io`

Raised in these cases, each with the path that failed:

| Failure                                                                 | `path`             |
| ----------------------------------------------------------------------- | ------------------ |
| a relative `cwd` cannot be resolved (§2.2)                              | `cwd` as given     |
| `cwd` is missing, is not a directory or cannot be checked (§2.2)        | the resolved `cwd` |
| a directory cannot be read                                              | the directory      |
| the `stat` of a link fails, unless it finds nothing there (§5.3)        | the link           |
| the `lstat` of a seed segment fails, unless nothing can be there (§9.4) | the segment's path |

The cause is the system's error. For a `cwd` that is not a directory, where no call failed, it is an error that says `cwd is not a directory`.

A directory read fails when the directory cannot be listed or one of its entries cannot be typed. Two things are not failures of the directory:

- A directory that its parent listed can be gone when it is read: removed, or replaced by a file. It is left out, as if it had gone before its parent was read.
- An entry can vanish between the listing and its typing, which happens on a filesystem whose listings carry no types. It is left out.

An entry that cannot be typed for another reason is the directory's failure, and the error names the directory.

Every other I/O failure is raised. No option silences one, and there is no error callback.

### 9.4 Failures while seeding

Seeding `lstat`s the segments of each prefix one by one (§7.1). A failure is sorted by whether anything can be there.

Nothing can be there, and the prefix is dropped without an error, when:

- the `lstat` finds nothing there, in the sense of §5.3: ENOENT, ENOTDIR, ELOOP or EINVAL;
- the segment holds a NUL byte;
- the `lstat` fails with ENAMETOOLONG, and the directory can be listed and does not hold the segment. This is a name too long for any directory, or a missing entry under a path too long as a whole.

A walk from `cwd` lists none of these, so that branch of the pattern matches nothing that exists.

Any other failure raises `Io`, which names the segment's path. Examples are EACCES, and ENAMETOOLONG for a segment that the directory lists or in a directory that cannot be listed. A seed never turns such a failure into an empty result.

Permissions and path length are where a seed and a walk from `cwd` see different things (§7.2):

- Under a directory that can be entered but not listed, a seed finds its file where the walk raises `Io`. The spelling test of §7.1 has no listing to use there, so the seed finds the file under any spelling the filesystem opens.
- Under a directory that can be listed but not entered, a seed raises `Io` where the walk lists the names.
- An entry whose path is too long as a whole, in a directory whose path is not, raises `Io` in a seed where the walk lists it.

With `caseInsensitive: true` there are no seeds (§7.3), and each case goes as in a walk from `cwd`.

In each case the walk returns the file or raises `Io`. It never passes over a file in silence.

## Appendix A: Differences from Other Walkers

| Behavior                     | globstar                                                | fast-glob                                     | tinyglobby                   | globby                                                     |
| ---------------------------- | ------------------------------------------------------- | --------------------------------------------- | ---------------------------- | ---------------------------------------------------------- |
| Concurrent directory reads   | yes (JS `glob`)                                         | yes (`@nodelib/fs.walk`)                      | yes (`fdir`)                 | yes (fast-glob)                                            |
| Files only                   | always                                                  | configurable, default files                   | configurable, default files  | configurable, default files                                |
| I/O errors are reported      | yes (no opt-out)                                        | yes (an unreadable directory throws `EACCES`) | no (silent, via `fdir`)      | yes (as fast-glob)                                         |
| A bad `cwd` is reported      | yes (before any read)                                   | a file `cwd` throws                           | no (empty result)            | a file `cwd` throws                                        |
| `!` prefix routes to ignore  | yes (by parity: `!!x` is `x`)                           | yes (one `!`)                                 | yes (one `!`; `!!x` dropped) | yes (`!!x` ignores `x`; an all-`!` list expands to `**/*`) |
| Seeding from static prefixes | yes (every pattern's heads, one seed per covering head) | yes                                           | yes                          | yes                                                        |
| Entries with file types      | JS: no; Rust: yes                                       | yes                                           | no                           | yes                                                        |
| Error callback               | no                                                      | no                                            | no                           | no                                                         |
| `followSymlinks` default     | `true`                                                  | `true`                                        | `true`                       | `true`                                                     |
| Link cycles broken           | yes (target identity along the route)                   | no                                            | yes (`fdir`)                 | no                                                         |
| `followSymlinks: false`      | link returned, not entered ¹                            | link skipped ¹ ²                              | link skipped ¹               | link skipped ¹ ²                                           |
| Dangling link                | skipped when read through, returned as a link when not  | dropped                                       | dropped                      | dropped                                                    |

¹ A link in the literal head of a pattern that goes on below it is still entered, so `link/*` returns the files of the target. tinyglobby does not read it for `link/**`.
² With `onlyFiles: false`, the link is returned and not entered.

With links not followed, walkdir, wax, node-glob and Node's `fs.glob` return a matching link as itself, as globstar does.

Versions compared, with their default options: fast-glob 3.3.3, tinyglobby 0.2.17 and globby 17.0.0. The sentence on links not followed compares walkdir 2.5.1, wax 0.7.0, node-glob 15.0.3 and the `fs.glob` of Node 26.

**Ignore.** The rule of §3.2 against the ignore option of other walkers (`exclude` for `fs.glob`, `.not` for wax, a `.gitignore` for git), with `dot` off. The tree holds `dist/a.js`, `dist/sub/b.js`, `dist/.cache/x`, `src/dist/c.js` and `.env`.

| Case                                                       | globstar         | git                                                    | `fs.glob` | tinyglobby | fast-glob      | node-glob | wax       |
| ---------------------------------------------------------- | ---------------- | ------------------------------------------------------ | --------- | ---------- | -------------- | --------- | --------- |
| `dist` leaves out `dist/a.js` from `**/*.js`               | no               | yes                                                    | yes       | yes        | yes            | no        | no        |
| `dist/*` leaves out `dist/sub/b.js`                        | no               | yes                                                    | yes       | yes        | no             | no        | no        |
| `dist` leaves out `dist/a.js` from the pattern `dist/a.js` | no               | yes                                                    | yes       | yes        | no             | no        | no        |
| `dist` leaves out `dist/.cache/x` from `dist/.cache/*`     | no               | yes                                                    | yes       | no         | no             | no        | no        |
| `dist/` leaves out the files in `dist`                     | yes              | yes ¹                                                  | yes       | yes        | no             | no        | no        |
| `dist` leaves out `src/dist/c.js`                          | no               | yes                                                    | no        | no         | no             | no        | no        |
| `*` leaves out `.env` from `.*`                            | yes              | yes                                                    | no        | no         | yes            | yes       | yes       |
| `!x` as an `ignore` entry                                  | `InvalidPattern` | brings `x` back unless a directory above it is ignored | no effect | no effect  | leaves out `x` | no effect | no effect |

¹ At any depth, as for `dist`.

node-glob and wax give the result of §3.2 in every row but `dist/` and the last: they match each path alone, as globstar does, and a `dist/` in them matches no file. `fs.glob`, git and globwalk 0.9.1, which reads its patterns as `.gitignore` lines, leave out a directory that an entry matches, with everything below it, which globstar does for `dist/` and `dist/**` only. A `.gitignore` line without a `/` matches at any depth, so the line `dist` is written for globstar as `**/dist/**`. tinyglobby does as `fs.glob`, but misses a dot-led name below an ignored directory. fast-glob leaves out what is below a directory for some entries only (`dist`, not `dist/*`), and only below the directory its walk starts from. tinyglobby and `fs.glob` do not let an entry match a dot-led name under `dot: false` (§4.4). git 2.54.0, Node 26.0.0, and the versions above.

## Appendix B: Glossary

| Term          | Meaning                                                                                                            |
| ------------- | ------------------------------------------------------------------------------------------------------------------ |
| Walk          | One run of the walker: it returns the files below `cwd` that the patterns select (§2).                             |
| `cwd`         | The base directory: the patterns are relative to it, and the traversal starts from it (§2.2).                      |
| Entry         | One name in a directory's listing, with its type: file, directory, symbolic link or special file (§2.3).           |
| Relative path | The names from `cwd` down to an entry, joined with `/`. Patterns are matched against it (§2.3).                    |
| Positive set  | The patterns that select files, compiled into the matcher `positive` (§4).                                         |
| Ignore set    | The patterns with an odd count of leading `!`s and the `ignore` entries, compiled into the matcher `ignore` (§4).  |
| Ignored file  | A file `ignore` matches. It is not returned (§3.2).                                                                |
| Split         | The routing of a pattern by the count of its leading `!`s: odd to the ignore set, even to the positive set (§4.2). |
| Body          | A pattern without its leading `!`s (§4.2).                                                                         |
| Read through  | Said of a link that stands for its target and has the target's type (§5).                                          |
| Named path    | A path a positive pattern goes on below: a directory on the way to its static prefix, or that prefix (§5.2).       |
| Nothing there | What a `stat` or `lstat` finds when it fails with ENOENT, ENOTDIR, ELOOP or EINVAL (§5.3).                         |
| Route         | The links the walk entered on its way from `cwd` to a directory, each with its target's identity (§5.4).           |
| Frame         | A directory to read: its absolute path, its relative path and its route (§6).                                      |
| Static prefix | A literal path that the matches of one expansion of a pattern start with (GLOB_SPEC §17).                          |
| Seed          | What a static prefix gives the walk to start from: a seed file or a seed frame (§7.1).                             |
