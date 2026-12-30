# 04. The Walker

The walker enumerates the files under a base directory that a set of patterns selects, reading as few directories as the matcher allows. WALKER_SPEC.md states its contract; this note describes the two implementations: the JS package `packages/globstar-walk/src/walk.js`, with an asynchronous and a synchronous operation, and the Rust crate `crates/globstar-walk/src/lib.rs`, an iterator. Both apply the same per-entry rule (§4), yield files only, and differ in scheduling (§5).

## 1. Structure

A walk holds its matchers and the base:

| Field             | Meaning                                                                                   |
| ----------------- | ----------------------------------------------------------------------------------------- |
| `matcher`         | the union of the positive patterns                                                        |
| `ignore`          | the union of the `ignore` option and the `!`-routed patterns, or none                     |
| `cwd`             | the base directory, resolved to an absolute path                                          |
| `follow_symlinks` | whether a link is read through to its target                                              |
| `named`           | without `follow_symlinks`, the paths a pattern goes on below, each escaped to match itself |

The unit of work is a *frame*: a directory's absolute path, its path relative to the base (with `/`), and the links entered to reach it (§7). The JS walk keeps its seed frames and seed results in a context; the Rust walk is a struct with a stack of frames, the directory being read, a buffer of seed results, and a scratch buffer for the relative path of the entry being judged.

## 2. Preprocessing

**Normalization** (`normalize_pattern`, WALKER_SPEC §4.3). A pattern that starts with `/` is refused. Runs of `/` collapse, `.` segments are dropped, a `..` takes back the segment before it (refused when there is none, or when that segment holds one of `*?[]{},\`), and a trailing `/` becomes `/**`, or `**` when no segment is left. A pattern with no segment left and no trailing `/` (`.`, `d/..`) selects nothing and is dropped; the written empty string is kept for the matcher to refuse.

**The `!` split** (`splitBangs`, WALKER_SPEC §4.2). The pattern's leading `!`s are counted and removed, and the rest is normalized; a body that then starts with `!` gets it escaped, since only the leading `!`s count. The parity of the count routes the body to the positive or the ignore set. Each body keeps the text it came from, for error messages.

**Length** (`check_length`, WALKER_SPEC §9.2). A written pattern or ignore entry longer than 65,536 bytes is refused before it is normalized, and named by its first 64 characters. The normalized text is held to the same limit, as a trailing `/` adds `**`. The JS walker measures UTF-8 bytes only for a string that could be that long (more than a third of the limit in UTF-16 units).

**Compilation** (`compile_union`). The positive set, then the ignore set with `dot` on (WALKER_SPEC §4.4), each as one union; an ignore entry that starts with `!` as written is refused before it is normalized. A member that does not compile is reported as the caller wrote it, with the matcher's error (`InMember` names the member of a union) and, when normalization changed the member, a note naming the text the error's offsets refer to. The base is resolved and validated before the empty-positive-set return, so a bad base is reported whatever the patterns.

**The base.** `path.resolve` in JS; `std::path::absolute` followed by a textual removal of `.` and `..` in Rust, so that both runtimes resolve one base string to one directory without consulting the filesystem.

## 3. Seeding

`init_from_prefixes` turns the matcher's static prefixes (note 03, §14) into seed frames. A walk from the base would reach each prefix by judging one entry per segment; seeding judges the same entries without reading the directories on the way. A walk with `case_insensitive` seeds the base alone (§3.2).

```
for each prefix p of matcher.static_prefixes():
    if p = "":  seed the base itself; continue
    split p at `/`
    if a segment is "", "." or "..":  drop p          (no listing yields these)
    frame ← the base
    for each segment, in order:
        if it is not the last and the previous prefix judged the same path:
            go on from the frame it gave, or drop p if none
        if the segment's spelling could open another entry and it is not in the
           listing of frame as written:  drop p         (§3.1)
        lstat(frame / segment)
            nothing can be there (ENOENT, ENOTDIR, ELOOP, EINVAL, a NUL byte, or ENAMETOOLONG
               for a segment the listing of frame lacks):  drop p
            any other failure:  report Io for that path; drop p
        judge the segment by the per-entry rule (§4) as the only entry of frame
        if it is the last segment:  its file goes to the results, its frame to the seeds
        else if it gave no child frame:  drop p
        else frame ← that child frame
```

A prefix reuses only what the previous one judged. The prefixes come in byte order (GLOB_SPEC §17), so the ones under a folder follow each other, and each folder on the way is judged once. A table of every folder judged would do the same with memory that grows with the folders, while the previous prefix's folders are one path.

The Rust walker seeds on the first `next()`, so the seeds see the tree the walk sees. Seed results are yielded before any directory is read.

### 3.1 Names that open another entry

A name reaches an entry its directory lists under another spelling on a filesystem that ignores Unicode normalization (APFS opens an NFC spelling of a name stored NFD) and under Win32 for a name it rewrites: one that ends in `.` or a space, a device name (`CON`, `PRN`, `AUX`, `NUL`, `COMn`, `LPTn`, with any extension), one that holds a `:`, or one that holds a `~` (NTFS opens a long name by its 8.3 short name, `NODE_M~1`). Such a segment is accepted only when the directory lists it as written (`listed`); a directory that cannot be read leaves the decision to the `lstat`.

**Proposition 1 (seeding is invisible).** The files a seeded walk returns are the files a walk from the base returns, unless the filesystem opens a prefix's spelling as an entry of another case (§3.2, WALKER_SPEC §7.3) or permissions and path length differ (WALKER_SPEC §9.4).

*Proof sketch.* By note 03, Proposition 2, every file the pattern matches lies below some static prefix, so a walk from the base returns no file outside the seeded subtrees. Within a subtree, both walks read the same directories and apply the same rule to the same entries. On the way to a prefix, the seeded walk judges each segment by the rule a walk from the base would apply to the same entry when its parent is read, with the `lstat` of the segment standing in for the listing's type; the guard of §3.1 ensures the segment is an entry that listing holds, and a segment that nothing can be at drops the prefix, as a walk from the base would never list it. The two walks therefore reach the same frames and return the same files. ∎

### 3.2 Case

A spelling opens one entry at most, and a matcher that folds case accepts every spelling of a name. On a case-sensitive filesystem the seed `en.js` does not open `EN.js`, though the matcher accepts `EN.js`. A seed that found every spelling would list each directory on the way and compare the names folded, which is what a walk from the base does. So a walk with `case_insensitive` takes the empty prefix alone. Every name it judges comes from a listing, each directory is read once whatever spellings the patterns hold, and the paths carry the names as listed. Proposition 1 then holds for it with no case exception. Over seeding, it costs one listing for each directory on the way to a prefix, in place of one `lstat` per segment, and `match_dir` still keeps it out of every directory that cannot hold a match.

## 4. The per-entry rule

`Rules::judge` (Rust) and `processDirents` (JS) apply WALKER_SPEC §6.1 to one entry of a frame. The order is the one that costs least: tests that need no system call come first.

```
if the name is not valid UTF-8:                        skip
rel ← frame.relative, "/", name
if the entry is a link and (follow_symlinks or
       (named matches rel and not ignore.match_dir(rel).matches_all_below)):
    if (not matcher matches rel or ignore matches rel)
       and (not matcher.match_dir(rel).may_match_below
            or ignore.match_dir(rel).matches_all_below):
                                                       skip      (before its stat)
    type ← stat(frame / name)
    if stat fails, and something is there:             Io
    if stat finds nothing there and follow_symlinks:   skip      (dangling or looping)
    if not follow_symlinks and it is no directory:     type ← link
if the type is a FIFO, socket or device:               skip
if the type is not a directory, or the entry is a link and not follow_symlinks:
    if matcher matches rel and not ignore matches rel:  yield the file or link
if the type is not a directory:                        done
if ignore.match_dir(rel).matches_all_below:            done      (`d/**`, `**/d/**`, …)
if not matcher.match_dir(rel).may_match_below:         done
if the entry is a link:
    if its target is already among frame.links:        done      (a cycle, §7)
    links ← frame.links + this link
child frame ← (frame / name, rel, links)
```

A link is judged before its `stat`, so that one that could be neither returned nor entered is never resolved. The absolute path of an entry is built only when it is yielded, entered or typed through a link; the JS walker builds it for a yielded file only under `absolute: true`, and returns `rel` itself otherwise. An ignore entry is a test on files: one that matches a directory's own path (`dist`, `**/test*`) leaves out a file of that name only, and the directory is read (WALKER_SPEC §3.2). A directory is skipped when `matches_all_below` holds for the ignore set there, which it does, under either `dot`, for an entry that ends in `/**` or was written with a trailing `/`, and for `**/node_modules/**/*` as well. An entry that covers some files of a directory only (`d/*`, `d/**/*.js`) costs the listing, and each file is tested.

The Rust walker tests a name's bytes. The JS walker's listing arrives decoded, with U+FFFD where the bytes did not decode, and that string may name another entry: `x\xff` reads as `x\uFFFD`, which a link beside it may be called. A listing that shows U+FFFD is therefore read again as bytes (`readEachEntry`, §6): a name that is not valid UTF-8 is dropped, and each of the others keeps the type the byte listing gives it, so no entry is judged under the name of another.

The soundness of the two skips is note 03: a directory skipped on `may_match_below = false` holds no match (Proposition 3), and one skipped on `matches_all_below` holds no file that `ignore` does not match (Proposition 4).

## 5. Scheduling

**Synchronous, JS.** A stack of frames, the seed frames reversed so the first pops first. A frame is read whole, its entries pass the rule, and its child frames are pushed in reverse so that the first child pops next: depth first, the entries of each directory in the listing's order.

**Rust.** The same stack, but a directory is read entry by entry: `Reading` holds the open listing, and `next()` yields each entry's result as it is judged, so a caller that stops early reads no more. Child frames are pushed as they are found, in the listing's order, and the slice pushed during the directory is reversed when the directory is done (`first_child` remembers where it starts), so the first child is read next. Memory follows the directories found, not the entries read. The iterator is fused: once the stack and the open listing are empty, every later call returns nothing.

**Asynchronous, JS.** Every seed frame is submitted at once, and every child frame as soon as the rule finds it; `submit` issues the read and counts it in `pending`. A read's callback decrements `pending`, applies the rule to the entries, submits the children, and resolves the promise when `pending` reaches zero. The first failure sets `failed` and rejects; a callback that arrives after that returns at once, so it neither rejects again nor submits more reads nor touches the result. Reads overlap on the runtime's thread pool; the order across directories is whatever order the reads complete in.

## 6. Errors

A directory read that fails is classified (`listing`, WALKER_SPEC §9.3):

- ENOENT or ENOTDIR: the directory its parent listed is gone, or is now a file; it is left out, as if it had gone before its parent was read. The base was validated first, so this never hides a missing base.
- ENOENT from the `lstat` a typeless filesystem's listing makes: an entry vanished between the listing and its typing. The directory is read again (`readEachEntry`), with types when the listing gives them, else by names alone, each typed by its own `lstat`. A name that is gone is left out. The Rust walker meets the same case as a `NotFound` from `DirEntry::file_type` and skips that entry.
- Anything else is `Io`, naming the directory being read. The JS synchronous walk throws and the asynchronous one rejects; the Rust iterator yields the error, and the next call goes on with the directories still on its stack.

A `stat` that fails while typing a link skips the entry when nothing is there (`leads_nowhere`: a dangling or looping link) and is `Io` naming the link otherwise (§7). A `lstat` that fails during seeding is classified by §3.

## 7. Symbolic links

A link is read through with `follow_symlinks`. Without it a link is yielded as itself when the patterns match it, and is entered as well on a named path: one that an expansion of a positive pattern spells out and goes on below. The matcher's `named_paths` reads them from the pattern with the pass that reads the static prefixes (note 03, §14), but keeps one that another covers, and takes the directory above the head of an expansion that ends there. The `named` matcher is the union of these paths, the last one of each prefix standing for those above it, each written with the escapes a pattern of its own needs (GLOB_SPEC §4.1), so it folds case as the patterns do, and a path is named when its `match_dir` is not `Pruned`: the union matches the path, or may match below it. For a union of literals the second is exact, whichever engine serves it, and a test in each twin holds it to that. A member for each directory on the way would give the same answers, but its text grows with the square of a long head: 8 KB of `a/` took about 800 MB that way. The static prefixes cannot stand in for them, since a shorter one covers the longer ones: `{**/*.md,dist/**}` has the prefix `""` alone. A link read through or on a named path is typed by `stat`, which follows it, and a link to a directory is entered. A link that could neither be returned nor lead to a file is skipped before its `stat`, so the walk never meets a failure it does not need; one that leads nowhere is skipped with `follow_symlinks` and stays a link without it, and any other `stat` failure is `Io`. Each frame carries the links entered to reach it, each with its target's identity: on Unix the target's `(dev, ino)`, which the typing `stat` gave, together with the link's own path; on Windows the target's canonical path. A link whose target is already among the frame's links closes a cycle and is not entered; the rest of the walk continues. An identity hit on Unix is confirmed by comparing the two links' canonical paths, since some filesystems hand out inode numbers that are not unique; a walk without a cycle therefore resolves no canonical path. Yielded paths keep the link's path; the canonical path is used for the cycle test only.

The Rust walker keeps a frame's links as a shared list (`Links`, an `Arc` cons list): a child frame reached without a link shares its parent's list, and one reached through a link prepends to it, so each link is held once however many directories wait below it. The JS walker copies the array when it appends.

The cycle test bounds each route down, not the walk: a directory that links reach by several routes is read once per route, and the paths of each route are yielded (WALKER_SPEC §5.4).

## 8. Paths

A child's absolute path is its parent's with one separator and the name (`join`, `withSep`): no normalization, since only listed names and the guarded segments of §3 are appended to the resolved base. The JS walker inserts `path.sep`, and nothing after a parent that already ends in it; the Rust walker lets `PathBuf::push` insert the platform's separator. Relative paths are built with `/` in both, so the matcher sees one spelling on every platform. The same string is the output: the JS walker's default result. In Rust it is the tail of the entry's absolute path, which every yielded path has after `cwd` and one separator: a `DirEntry` keeps that offset, and `relative()` borrows the tail, copying it only on Windows, where the separators in it are `\` and turn into `/`.

## 9. Complexity

The walk reads each directory it enters once per route to it, and makes one `stat` per link that is read through or on a named path and could be returned or entered, one `lstat` per seed segment (a segment before the last that the previous prefix shares counted once), and one listing per directory that holds a seed segment whose spelling could open another entry or whose `lstat` fails with ENAMETOOLONG: the names are kept while the seeds are read. The matcher is asked at most twice per directory (`match_dir` of each set) and at most twice per file (`is_match` of each set). A link that is typed costs up to four more, both questions to each set before its `stat`. Without `follow_symlinks` a link costs one more, `match_dir` of `named`, and one on a named path is also asked `match_dir` of `ignore` first and judged both as a file and as a directory, so ten at most. Memory is the frames found and not yet read: the depth of the tree times the fan-out in the synchronous walks, and the number of reads in flight in the asynchronous one.

## 10. Source map

| Symbol                                                                                        | File                                    |
| --------------------------------------------------------------------------------------------- | --------------------------------------- |
| `Walk`, `Frame`, `Reading`, `Rules::judge`, `Rules::visit`, `init_from_prefixes`, `read_next` | `crates/globstar-walk/src/lib.rs`       |
| `normalize_pattern`, `compile_union`, `check_length`                                          | `crates/globstar-walk/src/lib.rs`       |
| `Links`, `Link`, `listed`, `nothing_there`, `leads_nowhere`, `join`                           | `crates/globstar-walk/src/lib.rs`       |
| `WalkOptions`, `DirEntry`, `WalkError`                                                        | `options.rs`, `entry.rs`, `error.rs`    |
| `glob`, `globSync`, `prepare`, `initFromPrefixes`, `processDirents`                           | `packages/globstar-walk/src/walk.js`    |
| `compileUnion`, `checkLength`, `listing`, `readEachEntry`, `nothingThere`, `leadsNowhere`     | `packages/globstar-walk/src/walk.js`    |
| `normalizeOptions`, `normalizePattern`, `splitBangs`                                          | `packages/globstar-walk/src/options.js` |
| `realpath`, `listed`, `withSep`                                                               | `packages/globstar-walk/src/walk.js`    |
