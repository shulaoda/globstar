# WALKER_SPEC: The Filesystem Walker

**Status.** This document defines the filesystem walker of globstar, built on the matcher of [GLOB_SPEC.md](./GLOB_SPEC.md). It is normative. The pattern language, matching and directory matching are defined there. This document defines what the walker adds: its inputs, the preprocessing of patterns, the traversal, the output and the errors.

**Packages.** The walker is the JS package `@globstar/walk`. The Rust crate `globstar-walk` follows the same rules for the preprocessing (§4), the base directory (§5), the per-entry rule (§6.1) and seeding (§7). Its interface is its own: an iterator that yields the directories that match as well as the files, each entry with its absolute path and its relative path (§8.2), and that yields an I/O error in place and walks on. Since it yields directories, it keeps the patterns that end in `/` in its positive set (§4.4) and seeds from their prefixes as well, so where a seed and a walk from `cwd` see different things (**Case** in §7, §9.4) it can return what the JS walker does not: a file under a second spelling, or an `Io` error.

**Conventions.** Every sentence states what the walker does. Paragraphs headed *Remark* are informative.

## Contents

1. [Scope](#1-scope)
2. [Operations](#2-operations)
3. [Options](#3-options)
4. [Pattern Preprocessing](#4-pattern-preprocessing)
5. [The Base Directory](#5-the-base-directory)
6. [Traversal](#6-traversal)
7. [Seeding](#7-seeding)
8. [Output](#8-output)
9. [Errors](#9-errors)
10. [Symbolic Links](#10-symbolic-links)
11. [Differences from Other Walkers](#11-differences-from-other-walkers)
12. [Glossary](#12-glossary)

## 1. Scope

### 1.1 In scope

- Two enumeration operations, asynchronous and synchronous, that return the paths of the files under a base directory that a set of patterns selects.
- Pattern preprocessing: the routing of `!`-prefixed patterns into an ignore set and the normalization of each pattern to the spelling of walked paths.
- Traversal driven by the matcher's `match_dir` and `static_prefixes` (GLOB_SPEC §15, §17).
- The output form: files only, as paths relative to the base directory or absolute ones.
- The error model: pattern and I/O failures are reported, with the exceptions of §9.3, §9.4 and §10.

### 1.2 Out of scope

- The pattern language and its semantics (GLOB_SPEC.md).
- Gitignore-style re-inclusion, where a later rule cancels an earlier one.
- Filters on file contents.
- Watching for changes.

## 2. Operations

The walker offers two operations: an asynchronous enumeration, which returns a promise of the result, and a synchronous one, which returns the result directly. Both take the same inputs (a pattern or an iterable of patterns, and the options of §3), produce the same set of paths in the same form (§8), and fail in the same ways (§9). They differ only in how directory reads are sequenced (§6.2, §6.3) and therefore in the order of the result (§8.4).

A call runs in four steps:

1. The options are validated (§3), and the patterns are preprocessed and compiled into two matchers, `positive` and `ignore` (§4).
2. `cwd` is resolved and validated (§5).
3. The tree is traversed. Every entry of every directory read is judged by one rule (§6). The traversal starts at the directories the patterns name literally instead of at `cwd` (§7). This saves reads and gives the result of a walk from `cwd`, except in the cases §7 and §9.4 name.
4. The files selected are returned as paths relative to `cwd`, or as absolute paths (§8).

§9 defines the errors a step can raise, and §10 the treatment of symbolic links.

## 3. Options

### 3.1 Surface

| Option            | Type                          | Default | Meaning                                              |
| ----------------- | ----------------------------- | ------- | ---------------------------------------------------- |
| `cwd`             | string                        | `"."`   | the base directory (§5)                              |
| `dot`             | boolean                       | `false` | GLOB_SPEC §3.1, forwarded to every matcher           |
| `caseInsensitive` | boolean                       | `false` | GLOB_SPEC §3.2, forwarded to every matcher           |
| `followSymlinks`  | boolean                       | `true`  | §10                                                  |
| `absolute`        | boolean                       | `false` | §8.2                                                 |
| `ignore`          | string or array of strings    | `[]`    | §3.2; a bare string is a one-element array           |

An option present with the value `undefined` means its default, and so does an options value of `null` or `undefined`. Only the object's own keys are read. The walker rejects with a `TypeError`:

- an options value that is an array or not an object;
- a key outside the six above;
- a non-boolean `dot`, `caseInsensitive`, `followSymlinks` or `absolute`;
- a non-string `cwd`;
- an `ignore` that is neither a string nor an array of strings.

The synchronous operation throws the error, and the asynchronous one rejects its promise.

### 3.2 Semantics

**`cwd`.** The directory against which the patterns and the `ignore` entries are resolved, and the root of the traversal. It is resolved to an absolute path when the operation starts (§5), so a later change of the process's working directory does not affect the walk.

**`dot`.** Forwarded to the matcher. The walker's default is `false`, the convention under which `**/*` does not enter `.git` or `.cache`. This is the one option whose default differs between the matcher (`true`) and the walker (`false`), because hiding dotfiles is a filesystem convention and not a property of the pattern language.

**`caseInsensitive`.** Forwarded to the matcher (ASCII only, GLOB_SPEC §13). §7 states how seeding behaves under it.

**`followSymlinks`.** Whether a symbolic link is read through to its target. With `false`, a link is returned as itself, and one on a path a pattern spells out is still read through (§10).

**`absolute`.** Whether the returned paths are absolute instead of relative to `cwd` (§8.2).

**`ignore`.** A second set of patterns, naming the entries to leave out. The walk behaves as if every ignored entry, with everything below it, were not there:

- An entry (a file, a directory or a link) is *ignored* when an `ignore` entry matches its relative path. A directory is asked about with a trailing `/` as well as without one (§6.1). A non-directory, a link that is not read through included (§10), is asked about without one.
- An ignored entry is not returned, and an ignored directory is not read, so nothing below it is returned, not even a path a positive pattern spells out.

A path is therefore selected if and only if

```
selected(path) := positive(path)
                  ∧ ¬ignore(path)
                  ∧ ∀ d strictly between cwd and path.  ¬ignore(d) ∧ ¬ignore(d · "/")
```

where `positive` and `ignore` are the matchers of §4.4. The Rust walker, which yields directories, yields one only when `ignore` matches neither its path nor its path with a `/`. The rest follows from the two rules:

- `dist` ignores the entry `dist`, a file or a directory, and so everything below the directory. With `ignore: ["dist"]`, the pattern `**/*.js` does not return `dist/a.js`, although `dist` names no `.js` file, and the pattern `dist/a.js` returns nothing either.
- An entry that ends in `/` matches directories only, since only the form with the `/` can match it. `node_modules/` ignores the directory `node_modules` with everything below it, and never a file of that name. An entry that ends in `/.` counts as well, since §4.3 reads `d/.` as `d/`.
- `*` and `**` match the empty string, so `dist/*` and `dist/**` match `dist/`, as `dist/` does. Each ignores the directory `dist` with everything in it, and none ignores a file named `dist`. `dist/?*` ignores what is in `dist` and leaves the directory itself.
- What lies below an ignored directory is gone whatever its name. Under `dot: false`, `ignore: ["dist/**"]` takes `dist/.cache/x` as well, although the entry does not match that path.
- The path is the one the walk reaches the entry by, through the names of links, and never a link's target. `**/dist` ignores a link named `dist` wherever it points, and `out/dist/a.js` below a link `out` to a directory outside `cwd`, but not `d2/a.js` below a link `d2` to a directory named `dist`. One file can thus be ignored on one path and returned on another.
- Being ignored is a property of the path, so it does not depend on where the traversal starts. A seed is judged as a walk from `cwd` judges it (§7).

The `ignore` entries are compiled with the same `dot` and `caseInsensitive` as the positive set and, like every pattern, are anchored at `cwd`: `dist` is the `dist` in `cwd`, and `**/dist` is one at any depth. A `.gitignore` line without a `/` matches at any depth, and is written here with `**/` in front.

A positive pattern that ends in `/` matches directories only and therefore selects no file (§8.1).

Each `ignore` entry is a positive pattern. The set is not subject to the split of §4.2, and an entry that starts with `!` as written is the error `InvalidPattern` (§9.2). A `!` that normalization brings to the front, as in `./!x`, is part of the name, as in §4.2. As a whole-pattern negation (GLOB_SPEC §11.1) it would ignore everything except what it names, which is never what an ignore list means. A name that starts with `!` is written `\!`.

### 3.3 No other options

The walker has these six options and no others. In particular, there is no switch for directories in the output (the output is files only, §8.1), for an error callback (errors are reported, §9) or for entries with file types (the output is strings, §8.3).

## 4. Pattern Preprocessing

### 4.1 Input

The patterns are a string or an iterable of strings (an array, a set), read once. A string is treated as a one-element list. Anything else in the place of a pattern (a number, a `String` object, a string that holds a lone surrogate) is a `TypeError`, raised as §3.1 says. Each pattern and each `ignore` entry is first checked for length as written (§9.2).

### 4.2 The `!` split

Each pattern of the input is routed by its leading run of `!`:

1. The `!`s at the very start of the pattern are counted and removed.
2. The rest is normalized (§4.3), which makes `!./x` read as `!x`. A pattern with nothing left (`!./`, `!.`) is dropped, as §4.3 drops `./` and `.`.
3. A `!` counts only at the very start. A body that starts with `!` after normalization, as `./!x` and `!./!x` give, names a file whose name starts with `!`: the walker escapes it to `\!x` before compiling it.
4. An odd count sends the body to the ignore set, an even count to the positive set. This is the parity rule of GLOB_SPEC §11.1.

| Input           | `!` count | Body           | Set      |
| --------------- | --------- | -------------- | -------- |
| `src/**/*.ts`   | 0         | `src/**/*.ts`  | positive |
| `!**/*.test.ts` | 1         | `**/*.test.ts` | ignore   |
| `!!**/*.ts`     | 2         | `**/*.ts`      | positive |
| `!!!**/*.ts`    | 3         | `**/*.ts`      | ignore   |
| `!./dist/**`    | 1         | `dist/**`      | ignore   |
| `./!x`          | 0         | `\!x`          | positive |

So `["src/**/*.ts", "!**/*.test.ts"]` is equivalent to `["src/**/*.ts"]` with `ignore: ["**/*.test.ts"]`. A file name that starts with `!` is written escaped (`\!foo` or `[\!]foo`, GLOB_SPEC §11.3).

### 4.3 Normalization

Each pattern, positive or ignore, from the input or from the `ignore` option, is normalized before compilation, so that patterns are spelled as walked relative paths are spelled:

- A run of `/` collapses to one. `a//b/*` becomes `a/b/*`.
- A plain `.` segment is removed, since a listing never yields `.`. `./src/**` becomes `src/**`, and `a/./b` becomes `a/b`.
- A last `.` names the directory before it and becomes a trailing `/`. `d/.` becomes `d/`, and `*/.` matches no file.
- A `..` segment takes back the segment before it, by text alone, as `cwd` does (§5). `src/../*.js` becomes `*.js`, and a last `..` names a directory as a last `.` does, so `a/b/..` becomes `a/`. A symbolic link is not followed for this, so `link/..` is `cwd` wherever the link points.
- A pattern that normalizes to nothing (`.`, `./`, `d/..`) matches nothing and is dropped.

The empty pattern is not dropped. It does not compile (`Empty`, GLOB_SPEC §6.1), and neither does a pattern that is nothing but `!`s. An escaped form (`\.`) is untouched. A `/` in a pattern is always structural (`\/` is an error, GLOB_SPEC §4.2), so the textual rewrite is exact.

Patterns are scoped to `cwd`, and the forms that would point elsewhere, or nowhere certain, are the error `InvalidPattern` (§9.2), checked on what follows the leading `!`s:

- A pattern that starts with `/`. It could mean `cwd` itself, as `/build` does in a `.gitignore`, or the filesystem root, as it does in walkers that take absolute paths; the walker reads it as neither. A caller who wants to walk `/etc` passes `cwd: "/etc"`.
- A `..` with no segment before it to take back, as in `../x` and `src/../../x`. It would go above `cwd`, which a pattern cannot. A caller who wants the folder above passes it as `cwd`.
- A `..` after a segment that holds a wildcard, a class, a brace or a `\`, as in `*/../x`. Which folder it leaves depends on what the segment matched, and walkers read it differently.

A name that holds dots (`..x`, `...`) is a name, and an escaped `\.\.` names a `..` that no listing yields. A `..` that is not a whole segment of the text, as in `{a/..,b}/x`, where the segment is `..,b}`, stays as written and matches nothing.

### 4.4 Compilation

After preprocessing the walker compiles two matchers:

- `positive`: the union of the positive set, without the patterns that end in `/`. Such a pattern matches directories only (§3.2), so no file, and is compiled for its errors alone. The test reads the written end, so a brace branch that ends in `/` stays: `{**/,zz}` reads every directory for `**/`, which selects no file;
- `ignore`: the union of the `ignore` option and the `!`-routed set, or none when both are empty.

When the positive set is empty after preprocessing (an empty list, or one whose entries all route to the ignore set, reduce to nothing or end in `/`), the walker returns an empty result without reading a directory. `cwd` is still validated and the `ignore` set still compiled, so their errors are reported (§9).

When a matcher does not compile, the walker raises `InvalidPattern` (§9.2), naming the member as the caller wrote it (`!src/[z-a]`, not the body `src/[z-a]`) and the reason. When preprocessing changed the member, the reason names the text its byte offsets refer to.

## 5. The Base Directory

The walker resolves `cwd` to an absolute path when the operation starts, by text alone. The empty string is the process's working directory. `.` and `..` segments are removed without consulting the filesystem, so `jump/..` is the directory that holds `jump`, even when `jump` is a link. No link is resolved. When the process has no working directory, as when that directory was removed, a relative `cwd` cannot be resolved, and the walker raises `Io` with `cwd` as given (§9.3).

The resolved `cwd` is then validated. It has to exist and to be a directory. Otherwise the walker raises `Io` with `cwd` as the path (§9.3). A mistyped `cwd` therefore fails at the start rather than producing an empty result.

## 6. Traversal

The traversal reads directories and judges each of their entries. It starts from the *seed frames*, which are `cwd` itself or directories below it that the patterns name literally. Seeding (§7) chooses them and guarantees the result of a walk from `cwd`.

### 6.1 The per-entry rule

A frame is a directory to read. It holds the directory's absolute path, its path relative to `cwd`, and the list `links` of the symbolic links entered to reach it, each with the identity of its target (§10). The frame for `cwd` has no links, and a seed frame has the links met on its prefix.

A child's relative path is the frame's relative path, a `/` when that path is not empty, and the child's name. Its absolute path is formed as §6.4 says.

Each entry of the directory is judged by the steps below, in order. The listing gives the entry's name and type.

1. **Unnameable entries.** An entry whose name is not valid UTF-8 is skipped, because no string names it and no directory can be read through it. The test is made on the name's bytes. A listing decoded to strings puts U+FFFD where the bytes do not decode, and the string it gives may be the name of another entry of the directory, such as a link or a device beside a directory or a file. An entry is never judged under the name of another.
2. **Ignore.** If there is an `ignore` matcher and it matches the child's relative path, the entry is skipped. This precedes any `stat`, so an ignored link is never resolved.
3. **Type.** A regular entry has its own type. A symbolic link that is read through (§10) takes its target's type, found by `stat`. A link that is not read through, or whose `stat` fails (a dangling or looping link), remains a link, a non-directory.
4. **Special files.** A FIFO, a socket or a device, which is neither a directory, a file nor a link, is skipped (§8.1).
5. **Branch on the type.**
   - A non-directory is returned when `positive` matches its relative path.
   - A directory is read only for the files below it. It is skipped when `ignore` matches its relative path with a trailing `/` (§3.2), or when `may_match_below` of `positive.match_dir` on its relative path is false. Otherwise a child frame is created, whose `links` are the frame's, plus this entry when it is a link to a directory. A link whose target is already the target of a link in the frame's `links` closes a cycle and is not entered (§10).

### 6.2 The synchronous operation

The synchronous operation reads one directory at a time, depth first. It takes the seed frames in order, and under each directory its child frames in the order the listing gave them. A failure that §9.3 raises ends the operation with that error, and the results gathered so far are discarded.

### 6.3 The asynchronous operation

The asynchronous operation may read several directories at once. Every seed frame and every child frame may be read as soon as it is known. The operation resolves with the result when every read has completed. The first failure that §9.3 raises rejects the promise with that error. A read that completes after the rejection does not reject again, starts no further read and does not change the result.

### 6.4 Path joining

A child's absolute path is its directory's absolute path, one separator (§8.2) and the child's name. No separator is added when the directory's path already ends in one. No other joining or normalization takes place. Only names from listings and prefix segments guarded by §7 step 1 are appended to the resolved `cwd`.

## 7. Seeding

The matcher's static prefixes (GLOB_SPEC §17) are the literal heads every match starts with, one per brace expansion, at a segment boundary. The walker begins its traversal at them instead of at `cwd`, so that directories no expansion can match are never read. The empty prefix, produced by a pattern that begins with `**/` or has no literal head, seeds one frame at `cwd` itself.

Seeding gives the result of a walk from `cwd`. It skips work and does not change what is returned, except where the filesystem resolves a spelling by its own case rules (**Case**, below) and where permissions or path length make a seed and a walk see different things (§9.4). A prefix is therefore reached the way a walk from `cwd` reaches it, segment by segment. Each segment is judged by the per-entry rule of §6.1 as if it were the only entry of its directory, with the result of `lstat` standing in for the directory entry. Every rule of the walk then holds for seeds as well: ignore entries and directory-only entries, special files, `followSymlinks`, the cycle rule and broken links. For each prefix:

1. The prefix is dropped when any of its segments is `..`, `.` or empty, split at every separator of the platform (on Windows a `\` as well). A listing yields none of these, so no walk from `cwd` reaches such a path, and `..` would leave `cwd`. A brace branch that starts with `/` gives such a prefix. `{a,/b}/*` has the prefixes `a` and `/b`, and `/b` is dropped.
2. Each segment, from `cwd` down:
   - A segment whose spelling could open another entry has to appear in its directory's listing as written. Otherwise the prefix is dropped, because a walk from `cwd` compares names as listed and never matches such a spelling. There are two kinds. One is a non-ASCII name on a filesystem that ignores Unicode normalization, where an NFC spelling opens a name stored as NFD. The other is a name that Windows reads as another: one that ends in `.` or a space, a device name (`NUL`, `com1`, `con.txt`), one that holds a `:`, or one that holds a `~`, which NTFS may open as the 8.3 short name of a long one (`NODE_M~1` opens `node_modules`).
   - The segment is `lstat`ed. If nothing can be there (§9.4), the prefix is dropped silently. `{a,b}/foo` returns the results of the branch `a` when only `a/` exists. Any other failure is raised, as the walk would raise it (§9.3).
   - The entry is judged by §6.1. A segment before the last must yield a directory frame, from which the next segment continues. Otherwise the prefix is dropped, as a walk from `cwd` would not enter there. The last segment's result is the seed's. A matching file goes to the output, and a directory worth walking becomes a seed frame.

Seed frames, and the files seeds emit, keep the order of the prefixes, byte order (GLOB_SPEC §17). Seed files are emitted before any directory is read (§8.4).

**Case.** A static prefix is reached by its spelling in the pattern, whatever `caseInsensitive` is. The option reaches the matcher only, and what a spelling opens is the filesystem's decision.

- On a case-sensitive filesystem, a prefix spelled in another case than the directory does not resolve, and its subtree is not walked. `src/*.rs` with `caseInsensitive: true` returns nothing when the directory is `SRC`, although the matcher accepts `SRC/a.rs`. A caller who needs the matcher's answer writes the prefix in the directory's case, or begins it with a class (`[Ss]rc/*`), which leaves no literal prefix and walks from `cwd`.
- On a case-insensitive filesystem, the prefix resolves through the filesystem's own folding, under `caseInsensitive: false` as well, so a prefix spelled `src` reaches a directory `SRC`. The returned paths carry the pattern's spelling. So a pattern with a literal head returns paths that the matcher would reject against the directory's spelling, and prefixes that differ only in case (`{src,SRC,Src}/*`) each return the same file once. A caller who needs exact-case walking begins the pattern with a class.
- A segment that has to appear in its directory's listing as written (step 2) resolves in the listing's case only, on any filesystem. `CAFé/*` returns nothing when the directory is `café`, under `caseInsensitive: true` as well, and so does `Backup~1/*` on Windows when it is `backup~1`.
- On a case-insensitive filesystem, an `ignore` entry does not hold against a pattern that spells its literal head in another case. `.GIT/config` reaches `.git/config` past `**/.git/**`. A caller whose ignore list must hold against patterns from others walks with `caseInsensitive: true`, which folds the ignore set as the filesystem folds names.

## 8. Output

### 8.1 Files only

The result holds file paths only. A directory is never returned, even when a pattern matches it in the matcher's sense. A FIFO, a socket or a device is never returned. A symbolic link that is read through takes its target's type (§10). One that is not, or that resolves to nothing (dangling or looping), is returned like a file when it matches, so with `followSymlinks: false` the result can hold a link to a directory.

### 8.2 Path form

Each path is the file's relative path (§6.1): the text the patterns matched, its names joined with `/` on every platform. It is never empty and never begins with `./` or `../`, since no walked path leaves `cwd` (§4.3, §7). One file has one spelling whatever the pattern's shape.

With `absolute: true`, each path is absolute instead, formed from the resolved `cwd` (§5) and the relative path. The separators the walker inserts are `/`, while the resolved `cwd` keeps the platform's form (`C:\proj` on Windows). A `cwd` that ends in a separator (`/`, a drive root `C:\`) gets none added. Under a verbatim `cwd` on Windows (`\\?\C:\proj`), where Win32 reads no `/`, the walker inserts `\`.

The Rust walker's entries carry both: the absolute path, joined with the platform's separator, and the relative path as here.

### 8.3 Result

The result is a fresh array of strings, allocated per call.

### 8.4 Order

- The synchronous operation returns the seed files (§7), then each seed's subtree depth first. Within a directory the files come first, in the order of its listing, and then its subdirectories in that order.
- The asynchronous operation returns the seed files, then the files of one directory in the order of its listing. The order across directories is unspecified.
- The order of a listing is the filesystem's. A caller who needs a fixed order sorts the result.

## 9. Errors

### 9.1 Kinds

A walker error has a kind, `InvalidPattern` or `Io`, and the following fields:

| Kind             | Fields                                                                                      |
| ---------------- | ------------------------------------------------------------------------------------------- |
| `InvalidPattern` | `pattern`, the member as written; `reason`; `cause`, the matcher's error, when there is one |
| `Io`             | `path`, the path that failed; `cause`, the underlying error                                 |

The synchronous operation throws the error, and the asynchronous one rejects its promise. An argument of the wrong type is not a walker error but a `TypeError` (§3.1, §4.1).

### 9.2 `InvalidPattern`

Raised before any read, when a positive or `ignore` pattern does not compile, is too long as written, starts with `/` or has a `..` that goes above `cwd` or follows a wildcard (§4.3), or is an `ignore` entry that starts with `!` (§3.2). The matcher's error (GLOB_SPEC §6) is the cause. The last two cases have none.

A pattern or `ignore` entry longer than 65,536 bytes of UTF-8 as written is refused before the split of §4.2 and the normalization of §4.3, which could hide its length (`./` repeated 50,000 times and then `x` normalizes to `x`). The `cause` is the matcher's `TooLong` for that length, and the `pattern` field holds the first 64 characters of the text followed by `…`. Every pattern an error quotes is therefore within the limit.

### 9.3 `Io`

Raised when `cwd` does not exist or is not a directory (§5), and when a directory read fails, with two exceptions that are not the directory's failure:

- A directory its parent listed may be gone when it is read (removed, or replaced by a file). It is left out, as if it had gone before its parent was read.
- On a filesystem that keeps no entry types, a listing types each entry by `lstat` and fails when one vanishes in between. The walker then reads the names alone, types each by `lstat`, and leaves out the ones that are gone.

An entry that cannot be typed for another reason is the directory's failure, and the error names the directory being read.

The walker never silences an I/O error. There is no error callback and no log-and-continue. A caller who accepts unreadable subtrees catches the error and decides at its own level.

### 9.4 `stat` failures during seeding

A prefix's segments are `lstat`ed one by one (§7), and a failure is classified by whether anything can be there:

- When nothing can be there, the prefix is dropped silently. These are the failures ENOENT (missing), ENOTDIR (a segment is a file), ELOOP (a looping link), ENAMETOOLONG when the directory does not list the segment (a name too long for any directory, or a missing entry under a path too long as a whole), EINVAL and a NUL byte in the name. A walk from `cwd` lists none of these, so the branch of the pattern matches nothing that exists.
- Anything else (EACCES, ENAMETOOLONG for a segment the directory lists, and so on) raises `Io`, naming the segment that failed. A walk from `cwd` reaching that subtree would fail, and a seed must not turn the failure into an empty result.

A segment that `lstat` finds is judged by §6.1 like any entry, so a broken or looping link is a non-directory, returned when it matches (§10).

Besides case (§7), permissions and path length are where a seed and a walk from `cwd` see different things, because a seed `lstat`s its segments while a walk lists every directory on the way:

- Under a directory that can be entered but not listed, a seed finds its file where the walk fails.
- Under a directory that can be listed but not entered, a seed fails where the walk lists the names.
- An entry whose path is too long as a whole, in a directory whose path is not, fails in a seed where the walk lists it.

Every case reports a problem rather than hide one.

## 10. Symbolic Links

A listing reports a symbolic link as a link, without resolving its target.

- `followSymlinks: true` (the default): every link is read through. It is `stat`ed, which follows it. A link to a directory is treated as a directory and its target's entries are read. A link whose `stat` fails (dangling, looping, inaccessible) remains a link, a non-directory, and the walk continues. These failures do not raise `Io`.
- `followSymlinks: false`: a link is read through only on a named path, below. Any other link is neither `stat`ed nor entered. It remains a link, a non-directory, and is returned when it matches, as walkdir, wax, node-glob and Node's `fs.glob` do. Each entry is judged when its parent is read, and a directory replaced by a link after that is read through the link, so this option is no protection against a tree that changes during the walk.

**Named paths.** The paths a pattern of the positive set (§4.2) spells out, one that ends in `/` included, are its own static prefixes (GLOB_SPEC §17) and the directories on the way to them. `node_modules/foo/dist/**` names `node_modules`, `node_modules/foo` and `node_modules/foo/dist`, and `**/*.js` names none. Each pattern counts alone, so `dist/**` names `dist` beside `**/*.md`, whose empty prefix covers every other in the set the walk seeds from. A path is named when it matches one of these paths as a literal under the walk's options, so with `caseInsensitive` the pattern `DIST/**` names `dist`. Being named is a property of the path, so a seed and a walk from `cwd` read the same links (§7).

**Cycles.** Wherever links are read through, the walker breaks cycles. A frame carries the links entered to reach it (§6.1), each with its target's identity, and a link to a directory already among them is not entered. Only that descent is suppressed. The link names a directory and is not returned (§8.1), and the walk continues.

A directory's identity is its device and inode numbers, as the `stat` of §6.1 step 3 reports them. A hit is confirmed by comparing the two links' real paths, since some filesystems report inode numbers that are not unique. A walk without a cycle resolves no real path. On Windows a `stat` carries no such identity, and the walker compares real paths alone, in the on-disk spelling, so that `../A` and `../a` on a case-insensitive disk are one directory. On every platform a link whose real path cannot be found is not entered.

Returned paths keep the link's path as listed. A real path is never substituted into the output.

*Remark.* The cycle rule bounds each route down, not the walk. A directory that links reach by several routes is read once per route, and each route yields paths of its own, so links that lead the same way more than once multiply the work. Fifteen directories, each but the last holding two links to the next, give `**/f` 32,767 paths. A tree that others control is walked with `followSymlinks: false`, under which only the links on named paths are entered and none below them, so the work is bounded by the tree and the patterns. Such a link can still lead out of `cwd`.

## 11. Differences from Other Walkers

| Behavior                     | globstar                                                | fast-glob                                     | tinyglobby                   | globby                                                     | doublestar   |
| ---------------------------- | ------------------------------------------------------- | --------------------------------------------- | ---------------------------- | ---------------------------------------------------------- | ------------ |
| Concurrent directory reads   | yes                                                     | yes (`@nodelib/fs.walk`)                      | yes (`fdir`)                 | yes (fast-glob)                                            | n/a          |
| Files only                   | always                                                  | configurable, default files                   | configurable, default files  | configurable, default files                                | configurable |
| I/O errors are reported      | yes (no opt-out)                                        | yes (an unreadable directory throws `EACCES`) | no (silent, via `fdir`)      | yes (as fast-glob)                                         | configurable |
| A bad `cwd` is reported      | yes (validated first)                                   | a file `cwd` throws                           | no (empty result)            | a file `cwd` throws                                        | varies       |
| `!` prefix routes to ignore  | yes (by parity: `!!x` is `x`)                           | yes (one `!`)                                 | yes (one `!`; `!!x` dropped) | yes (`!!x` ignores `x`; an all-`!` list expands to `**/*`) | no           |
| Seeding from static prefixes | yes (every pattern's heads, one seed per covering head) | yes                                           | yes                          | yes                                                        | yes          |
| Entries with file types      | no                                                      | yes                                           | no                           | yes                                                        | yes          |
| Error callback               | no                                                      | no                                            | no                           | no                                                         | no           |
| `followSymlinks` default     | `true`                                                  | `true`                                        | `true`                       | `true`                                                     | `true`       |
| Link cycles broken           | yes (target identity along the route)                   | no                                            | yes (`fdir`)                 | no                                                         | no           |
| `followSymlinks: false`      | link returned, not entered ¹                            | link skipped ¹ ²                              | link skipped ¹               | link skipped ¹ ²                                           | varies       |
| Dangling link                | returned as a file when it matches                      | dropped                                       | dropped                      | dropped                                                    | not measured |

¹ A link that the pattern names in its literal head is still read through, so `link/*` returns the files of the target. tinyglobby does not read it for `link/**`.
² With `onlyFiles: false`, the link is returned and not entered.

Versions compared, with their default options: fast-glob 3.3.3, tinyglobby 0.2.17 and globby 16.2.4 (17.0.0 for the `followSymlinks: false` row). §10 compares walkdir 2.5.1, wax 0.7.0, node-glob 15.0.3 and the `fs.glob` of Node 26.

**Ignore.** The rule of §3.2 against the ignore option of other walkers (`exclude` for `fs.glob`, `.not` for wax, a `.gitignore` for git), with `dot` off. The tree holds `dist/a.js`, `dist/sub/b.js`, `dist/.cache/x`, `src/dist/c.js` and `.env`.

| Case                                                       | globstar         | git                                                    | `fs.glob` | tinyglobby | fast-glob | node-glob | wax       |
| ---------------------------------------------------------- | ---------------- | ------------------------------------------------------ | --------- | ---------- | --------- | --------- | --------- |
| `dist` leaves out `dist/a.js` from `**/*.js`               | yes              | yes                                                    | yes       | yes        | yes       | no        | no        |
| `dist/*` leaves out `dist/sub/b.js`                        | yes              | yes                                                    | yes       | yes        | no        | no        | no        |
| `dist` leaves out `dist/a.js` from the pattern `dist/a.js` | yes              | yes                                                    | yes       | yes        | no        | no        | no        |
| `dist` leaves out `dist/.cache/x` from `dist/.cache/*`     | yes              | yes                                                    | yes       | no         | no        | no        | no        |
| `dist/` leaves out the files in `dist`                     | yes              | yes ¹                                                  | yes       | yes        | no        | no        | no        |
| `dist` leaves out `src/dist/c.js`                          | no               | yes                                                    | no        | no         | no        | no        | no        |
| `*` leaves out `.env` from `.*`                            | no               | yes                                                    | no        | no         | yes       | yes       | yes       |
| `!x` as an `ignore` entry                                  | `InvalidPattern` | brings `x` back unless a directory above it is ignored | no effect | no effect  | no effect | no effect | no effect |

¹ At any depth, as for `dist`.

`fs.glob` gives the result of §3.2 in every row but the last. git and globwalk 0.9.1, which reads its patterns as `.gitignore` lines, differ in the rows on depth, on `.env` and on `!`. tinyglobby misses a dot-led name below an ignored directory. fast-glob leaves out what is below a directory for some entries only (`dist`, not `dist/*`), and only below the directory its walk starts from. node-glob and wax match each path alone and never leave out what is below a directory. fast-glob, node-glob and wax let an entry match a dot-led name under `dot: false`. git 2.54.0, Node 26.0.0, and the versions above.

## 12. Glossary

- **Walker.** The traversal layer that uses the matcher to enumerate the files under `cwd` that a set of patterns selects.
- **Frame.** One unit of work: a directory's absolute path, its path relative to `cwd`, and the links entered to reach it.
- **Ignored entry.** An entry that an `ignore` entry matches by the path the walk reaches it by, a directory with a trailing `/` as well. It is left out with everything below it (§3.2).
- **Named path.** A path a pattern of the positive set spells out: one of its own static prefixes, or a directory on the way to one. A link there is read through under `followSymlinks: false` too (§10).
- **Seed frame.** A frame made from a static prefix before any directory is read (§7).
- **Split.** The routing of `!`-prefixed input patterns to the ignore set (§4.2).
- **Static prefix.** The literal head of one expansion of a pattern, up to its last whole segment (GLOB_SPEC §17).
