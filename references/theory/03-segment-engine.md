# 03. The Segment Engine

Source: `crates/globstar/src/engine/segment/` (Rust) and `packages/globstar/src/engine/segment/` (JS). The JS implementation is a twin of the Rust one: the same layers in the same files, the same thresholds and the same answers. §12 and §16 list the points where they differ.

## 1. The model

Every construct of the dialect denotes a union, a concatenation or a closure of character sets (GLOB_SPEC §7–§10), and reading a path as characters is a finite-state step (GLOB_SPEC §2.1), so the language of a pattern is regular, and membership is decided by a nondeterministic automaton without backtracking. The engine builds that automaton over segments rather than bytes.

Every construct except `**` is confined to one segment (GLOB_SPEC §2.3): `*`, `?` and `[...]` cannot cross a separator, and dot protection is decided at segment starts. A `**` consumes whole segments: a leading `**/`, a middle `/**/`, a trailing `/**`, or the whole pattern. A pattern is therefore a graph of segment-shaped elements, and a path is matched one segment per element.

| Element        | Consumes                                               | Source                                         |
| -------------- | ------------------------------------------------------ | ---------------------------------------------- |
| `Lit(bytes)`   | one segment equal to the bytes                         | `src`, `.git`, an empty segment                |
| `Wild(m)`      | one segment the in-segment matcher `m` accepts (§7)    | `*.ts`, `[Dd]ebug`, `{a,b}?`                   |
| `G0`           | zero or more segments, empty ones included             | `**/`, `/**/`, a pattern that is `**`          |
| `G1`           | one or more segments                                   | a trailing `/**`: `a/**` accepts `a/`, not `a` |
| `Join`         | nothing; it stands for its successors                  | the graph walk, to share edges (§3.3)          |
| `Piece(entry)` | part of a segment, matched with the pieces glued to it | the graph walk, past the copy room (§3.4)      |

Empty segments are first-class (`a//b` is the sequence `a`, ε, `b`), which makes the strict separator rule of GLOB_SPEC §7.4 a matter of counting elements. A `**/` consumes empty segments as well, which is what makes the separators around it lenient (GLOB_SPEC §9.5).

A pattern without a brace whose branches cross a separator is one path through the graph, a *line* of elements. A crossing brace makes the graph branch. Most patterns are lines, and most of the layers below exist so that lines, and unions of lines, never reach the general machinery.

## 2. The layers

Compilation is one pass per layer, each linear in the pattern; a layer that enumerates pays for it from a room of its own (§9):

1. **Parse** (note 01): the AST, a union's members factored into one body.
2. **Literal ends** (`mod.rs`): the static prefixes (§14), read from the AST as written. Under `case_insensitive`, `fold.rs` then spells out each letter past ASCII that has other cases as a class of them (GLOB_SPEC §13), so the layers below fold ASCII alone and a call matches the path as it is. The suffix prefilter (§13) is read after that.
3. **Graph walk** (`graph.rs`): the AST to the element graph (§3). Each closed segment is compiled to its element (`wild.rs`, §7); the segments a brace cuts into pieces become one `GlueNfa` (§7.5).
4. **Chains** (`chain.rs`): the paths through the graph, while they are few and simple (§4).
5. **Picker** (`chain.rs`): how a union tries its chains, each after its gate or only those the chain index selects (§5).
6. **Graph NFA** (`graph_nfa.rs`): built unless one line or the literal set serves alone (§6).

What a call runs depends only on what compilation kept:

| The matcher keeps                    | `is_match`, after the prefilter                                                      | `match_dir`               |
| ------------------------------------ | ------------------------------------------------------------------------------------ | ------------------------- |
| one line (a chain with ≤ 1 globstar) | the line's anchored comparisons (§4.1)                                               | read from the line (§4.4) |
| the literal set alone                | the set, by binary search (§4.3)                                                     | read from the set (§4.3)  |
| chains, a picker and an NFA          | the literal set and the chains: each chain after its gate, or what the index selects | the NFA (§6)              |
| an NFA alone                         | the NFA                                                                              | the NFA                   |

The graph keeps no chains, and the NFA answers `is_match` as well, when a brace cut a segment into pieces, when the wildcard paths weigh more than the room (§9, §11.1), when there are more than 64 of them and the chain index cannot select them (§5), when the literal paths take more bytes (one more per path) than the room, when the paths read pass through more than four rooms of joins, or when a path has more than two globstars, or two with nothing between them.

## 3. The graph

One walk over the AST builds the graph. It keeps one *group* per distinct pair (boundary, partial segment) that reaches a point of the pattern: the nodes awaiting a successor (the group's *tails*), the boundary just crossed, and the in-segment nodes read since. Groups that agree on the last two continue as one, with the tails of both, so their continuations are the same nodes.

### 3.1 Braces

A brace whose branches cross a separator is not multiplied out: each branch is walked from the groups before the brace, and the groups the branches leave merge again. `{a/,b/}x` is four nodes, `a`, `b`, their join (§3.3) and one `x`, and `{a/,b/}` repeated `k` times before `x` gives `3k + 1` nodes rather than `2^k` sequences. The in-segment branches of such a brace are walked as one choice (`{a,b,/}` as `{{a,b},/}`, `regroup`). A node is reused when its element and predecessors already exist, which turns a union of names into a trie. Two hash maps serve the walk: one finds a node to reuse, one finds a group by its key past the first 16 groups.

A brace that crosses no separator stays inside its segment and belongs to the in-segment matcher (§7), unless it is the whole pattern: a union's members, or a pattern written as one brace, are walked as branches whatever they hold, so that the names among them join the literal set and the rest are chains of their own, each with its keys (§5), rather than one segment's choice.

### 3.2 Globstars

The parser reads a `**` beside text as a star (note 01, §2.1). One beside a separator, a brace or an edge of the pattern is decided per group as the brace expansions reach it (GLOB_SPEC §9.1): a group at a boundary that reads `**` holds it until the next token; a `/` makes it a pending `**/`, the end of the pattern a bare `**`, and anything else a star. Pending `**/`s count once (`**/**/` ≡ `**/`). The empty expansions of a brace beside a `**` continue as a *shadow* group while the `**` may still be a globstar (`{a,}**`, `**{,a}/`), and end once text makes it a star.

### 3.3 Joins

Every node but a join has one predecessor. A group whose tails are several gathers them into one `Join` node before a node follows them, a crossing brace copies them into its branches, or a brace that may be empty copies them into its shadow (§3.2); the join takes an edge from each tail, and what follows takes one from the join. Braces that may be empty, side by side, thus keep a few edges per brace: in `{a/,}`, `{**,a}/` or `{a,}**/` repeated `k` times each node would otherwise follow every one before it (`k²/2` edges). And each element has one position before it, which an NFA step enters once (§6). No NFA set holds a join, and a chain omits it.

A join gathered for a shadow group that then ended is followed by nothing (`/{,/{,a},}{,/}` leaves one), and a join may be followed by such joins alone. The graph links none of them: when the edges are laid out, a node nothing follows is taken from its predecessors, back to front, so that one which loses every successor goes too. Every edge points forward, so one pass does it, and every node the edges reach also reaches the end of the pattern.

### 3.4 The copy room and pieces

A segment that a brace's edge falls inside is copied into each branch: `x{a/,b}y` reads the segments `xa` and `xby`, and text after the brace is added to every segment the branches leave open. Partial segments of different lengths give a group each, so `a{a,/}` repeated `k` times would copy `O(k²)`. The copies are paid from the room (§9), six units per unit of the weight copied (`COPY_COST`), since every copy compiles its tokens again; a literal weighs its length, a class one plus its ranges, a brace one plus its branches (an empty branch weighs one) and any other token one. The price is a measured one: past the room a pattern builds and answers in half to three quarters of the time it takes at four units, and the pieces begin a little sooner, so a pattern whose copies the room pays at four units and not at six answers as slowly as one past the room (`**/`, then `*a{**,a}` nine times, then `?`: 20 times slower in Rust).

Past the room, the walk cuts each open segment into a *piece* at the brace's edge, and the pieces after the brace are *glued* to it: `x`, then `a` and `b` glued to `x`, and `y` to `b`. A piece is never copied, so the walk makes every node, edge and token a bounded number of times, and the graph is linear in the pattern. Ordinary patterns and large unions never reach the room, so their segments stay whole, with their chains and literal sets; a graph with pieces keeps no chains, and its sparse NFA holds the glue (§7.5).

## 4. Chains

`Graph::paths` enumerates the paths through the graph, depth first, joins omitted: a node's successors in the order the walk made them, and the end of the pattern after them (`**/a/*` before `**/a`, whichever is written first). A node ends the pattern once, however many branches end on it (`{a/**,a/**/**}` is one path). A path of literals only joins the literal set; every other path becomes a chain whose shape is fixed by the positions of its globstars. Let `m` be a chain's elements and `n` the path's segments.

### 4.1 A line: at most one globstar

- **No globstar.** Positional: `n` must equal `m`, and element `i` takes segment `i`. `O(n)`.
- **One globstar at `g`.** The head `0..g` is anchored against the first `g` segments (a literal is compared in place, without a scan for the segment's end), the tail `g+1..m` against the last `m − g − 1` segments, right to left. The globstar takes what remains; its arity (`G1` requires one segment, the overlap) is arithmetic on byte positions, and the `dot = false` rule is one scan of the absorbed bytes for `(^|/)\.`. `O(n)`, without search or backtracking.

### 4.2 A block: two globstars around elements

A path with two globstars around a block (`**/x/**`, `src/**/{a,b}/**`) is walked directly as well: the head from the front, the tail from the back, and the block found among the segments between, moving right only, with the dot rule checked in one scan of the middle. A union member of this shape costs what it would cost alone.

### 4.3 The literal set

The literal paths, a union of file names, are kept apart as one sorted set of whole paths and searched once by binary search, however many there are; only their bytes are bounded. A union whose paths are all literal keeps the set alone, no elements and no NFA, and answers `match_dir` from it too, with one more binary search: something below may match when a path starts with `d/` and goes on past it, `d` matches when the set holds `d`, or `d/`, which names `d` (GLOB_SPEC §15.2) and sorts just before the paths below it, and nothing covers all below.

### 4.4 `match_dir` from a lone line

One line with at most one globstar answers `match_dir` by the same anchored comparisons, reading from the line the tokens the NFA would hold after the directory: a head position when the directory ends inside the head, the globstar when it has taken everything after the head, and a tail position when the tail's first elements take the last segments. A position counts only when more than a last empty segment is left after it, since `d/` names `d` itself (GLOB_SPEC §15.2); the globstar, alive, takes one more segment and needs no such test. `d` matches when the line takes it whole, or when the last element takes the empty name of `d/` (`Elem::names_dir`: an empty literal, a globstar, or a segment a brace can leave empty, §7.4) and the elements before it take `d`: the head with at most a `G0` left after it, or the globstar and the tail without its last element. A line that ends in its globstar names `d` wherever the globstar is alive. Each tail alignment is a run of its own, so the runs are budgeted at 4,096 element comparisons (`MAX_TAIL_CHECKS`; tails of up to 91 elements stay exact), past which the answer is the safe one. Such a matcher keeps no NFA.

## 5. Selecting a union's chains

Every call passes the suffix prefilter (§13) first. One of two pickers then tries the literal set and the chains:

- **Gates**, for at most 10 wildcard chains (`LINEAR_CHAINS`), and for up to 64 when the index cannot file them. The literal set is searched first; then each chain is tried, in the order of §4, after two tests read from its ends: the path's last byte against a sketch of the bytes the chain may end with, and its first byte against a literal head's; then the last segment against the chain's last literal or affix (`ends_like`).
- **The chain index**, for more. Each chain is filed under the literal strings one of its anchored segments must have: its last element's segment (a name, `.DS_Store`; the end of an extension, `*.log`; the start of a prefix, `._*`), else its first element's, else the first of its block. The strings are read from the segment's compiled element: an affix's prefix or suffix, a suffix set's suffixes, the end or start of a piece-wise segment with its small classes expanded (`[Dd]ebug`, `*.py[cod]`); a brace around wildcards gives none. A segment with both a start and an end is filed under the longer, and under the start when they are as long: members that differ only in their end are already one chain (§8), and the ones left more often share an end (`n10*.js`, `n11*.js`). A chain whose anchored segments give no such string is filed by a literal the first of them holds (`*.so.*`, `*cache*/**`), cut to its first 16 bytes, and each segment in that role is searched for it. A key that more than four chains share (`CROWDED`) would pick them all on each hit, so those of them whose segment holds a literal of two bytes or more that the key does not read are filed under the key by that literal, and a segment that has the key is searched for them: the other end of an affix (`src*17`, under `src`, by `17`), else the longest run of bytes outside the piece the key reads (`s*17x*` by `17x`); an exact key reads every byte, and a byte alone is in most names. A table of such literals is kept sorted, with the set of bytes they start with, in either case under `ci`: one pass over a segment passes over the bytes that start none and compares the others with the literals that start with them. The literal set is filed under its paths' first segments, and searched when one of them is looked up. A key is its length and its outer four bytes, a lookup one hash probe, and a 64-bit sketch of the outer bytes skips the lookups that cannot hit. A path looks up its last segment, then searches its segments with the tables, a second pass over the path that a union without tables does not take, then looks up its first segment, then the others, and walks each chain selected, without the gates; a chain neither filed nor searched for is tried on every call. The walk decides; the index only chooses which chains to ask, so a 600-member ignore list costs a few lookups and one or two walks. A class product is cut at 64 strings, and the entries are bounded by the room (§9): a union whose chains would file more is scanned with gates instead.

  Up to 64 chains, a step's selection is a word of bits. Past 64 the index names each chain by its id and is the only picker: a step's selections are sorted and walked once each (JS: listed once per call by a stamp), the inner segments' together. Rust drops the repeats among them whenever they pass twice the ids, so a call keeps `O(W)` picks however long the path. An exact key compares the whole segment by a 32-bit hash, so names that differ only inside (`n17.js`, `n27.js`) file apart. A key that would file more than 64 chains files the NFA in their place: a path that has the key asks the NFA, last and once a call, after the chains its other keys select, so that no lookup walks more than a scan of 64 would. The index is built only while at most 64 chains are neither filed nor searched for; otherwise the NFA answers every call. A union of 50,000 members of ten shapes keeps 5,000 chains this way and answers in microseconds, where the NFA takes a tenth of a millisecond. Chains that share an element read its strings once.

## 6. The graph NFA

The NFA over the graph has one state per node and an accepting state, and it steps once per path segment: a state whose element takes the segment enters the closure precomputed for it (its successors, through a nullable `**/` or a join to theirs; a globstar keeps itself). It serves `match_dir` for every matcher but a lone line or a lone literal set, and `is_match` when the graph keeps no chains. Every ε-edge points to a later node, so every table is built in one backward pass. Its representation is chosen by size:

| Kind     | Condition                                                                                     | Step                                          |
| -------- | --------------------------------------------------------------------------------------------- | --------------------------------------------- |
| `Small`  | at most 64 states (32 in JS), no pieces                                                       | one `u64` active set, one OR per firing state |
| `Wide`   | Rust only: rows within 4 KiB (about 170 states), no position leading to more than 48 literals | the same over word rows                       |
| `Sparse` | everything else, and always with pieces                                                       | per position its successors, literals sorted  |

The sparse NFA keeps, per position, its successors in three parts, the literal ones sorted by literal, the nullable ones, the rest, and its active set lists states and whole positions ("every successor of `p` is entered"), so a step costs what it tests (one binary search for a position's literals) and the tables are linear in the graph. Entering a join enters its successors, as a `G0` does without staying. A step enters each position once, and each element has one position before it (§3.3), so a step tests each element at most once; a globstar the set holds fires once more, on the dot rule alone.

The prefix bit of `match_dir` is `active ∩ below`, where `below[s]` holds when some continuation from `s` reaches accept and is more than one empty segment: `d/` names `d` itself (GLOB_SPEC §15.2). The dense NFA reads it backwards from `reach1[s]`, a continuation of at least one segment: `s` is in `below` when it reaches accept through a later segment, or by one segment of its own that is not an empty literal. The sparse NFA, whose joins reach accept through no segment, keeps one level per element instead: how far its best continuation goes, through no segment, through one empty segment, or further. Each level holds the ones under it, and `below` is the top one. The match bit is the accepting state or `active ∩ names`, off the root, where `names[s]` holds when `s` takes the empty name of `d/` (§4.4) and then reaches accept through no segment. The dense NFA reads it from the closure after `s`; the sparse NFA keeps `quiet[s]`, accept through nullable elements alone, and asks the glue for a piece (§7.5). The all-below bit steps the active set over wildcard-only segments until it settles (§15.4), and gives up past its cap with the safe answer (GLOB_SPEC §15.5).

## 7. In-segment matchers

Each closed segment that is not all literal compiles, in `compile_wild`, to the first kind that holds it:

| Kind       | Shape                                                                                                            | Match                                                           |
| ---------- | ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `Affix`    | literal, a run of `*`s with at most one `?`, literal, any part possibly empty: `*.ts`, `?*.md`                   | length bounds and two anchored comparisons                      |
| `Suffixes` | literal, a run of `*`s with at most one `?`, an all-literal alternation: `*.{ts,tsx}`, a factored union of names | the prefix, then the suffixes that end as the segment does      |
| `Pieces`   | literals, `?`s and classes between `*`s, no brace: `a*b*c`, `a?b`, `n*d[k-m]e?txt`                               | the pieces the `*`s cut, each at its leftmost place             |
| `Generic`  | anything else: a brace around wildcards or classes, a product past its cap                                       | a bit-parallel Thompson NFA over the segment's nodes (`SegNfa`) |

`Affix` and `Suffixes` measure a segment in bytes, and a `?` takes a character of one to four bytes (GLOB_SPEC §14.3). The one `?` beside a `*` asks for at least one character, which is at least one byte, so these kinds keep it; any other `?`, as in `a?b` or `??*`, makes the segment `Pieces`.

A segment that holds an escaped `\` on Windows takes no path segment (GLOB_SPEC §4.2): it is kept as an `Affix` that requires more bytes than any segment has.

### 7.1 Suffix sets

The alternation is a list of any length, or a product of braces of up to 1,024 suffixes whose bytes stay within four times the nodes they come from, the rest drawn from the room (§9); past either bound the segment is `Generic`, which holds a product without multiplying it out. The suffixes are grouped by their last byte, so that a segment is compared only with the few that end as it does, in pattern order; four or fewer are scanned in turn after a sketch of their last bytes.

### 7.2 Pieces

A brace-free segment is the pieces its `*`s cut, each of a fixed number of positions, one literal byte, `?` or class per position (a class named once, however often it occurs). The first piece is compared at the segment's start and the last at its end, last position first, and each piece between is found at its leftmost place after the one before: that leaves the most room to the rest, so no match is missed and the search never moves back. Each piece is tried at each place in turn, so a segment costs `O(n · m)` at worst, as the in-segment NFA does. What the graph reads from a `Pieces` element is what it would read from the NFA: `NEVER` when a class takes no character, and dot protection unless the segment starts with a literal `.` or a positive class that lists it.

On an ASCII segment each position takes one byte. When a `?` or a class can take a character past ASCII and the segment is not ASCII, `matches_chars` runs the same search over characters: a `?` or class position takes the whole character at its place, the last piece is read back from the end one character at a time, and the search for a middle piece steps by characters.

### 7.3 The in-segment NFA

One state per node: a literal byte, a class (its ASCII members as a 128-bit set with negation and separators applied, and its ranges past ASCII), an any-character state (a `?` moves on; a `*` is its own successor with an ε-edge out) and the splits of a brace. The active set is a `u64` up to 64 states (an int32 up to 32 in JS) and a word slice beyond. Every ε-edge points to a later state, so one ascending sweep closes a set. Each state's closure is kept while all of them fit in 128 KiB (about 1,000 states), and a step ORs the closure of each state a byte fires; past that a step closes its set as it goes, so memory stays linear.

When a `?` or a class that can take a character past ASCII is among the states and the segment is not ASCII, `run_chars` steps instead (the glue NFA of §7.5 as well). At each character start it reads the character, and a `?` or class state that takes it reaches its successor as many bytes on; the sets due two, three and four bytes ahead wait in a ring of three. A literal byte and a `*` still step one byte. A `*` can stop inside a character, but no literal, `?` or class starts there, so no match ends inside one.

Under `dot = false` a protected leading `.` is taken only by a literal `.` or a positive class that lists it: the entry closure of a dot-led segment drops `*`, `?` and negated classes and passes no `*`. When no state of that closure takes a `.`, the whole segment is dot-protected and a dot-led segment is refused before the NFA runs.

### 7.4 What wildcards alone take

For the all-below bit of `match_dir`, each element knows whether its wildcards alone take every non-empty segment (`any_seg`). An affix or a suffix set reads it from its shape (`*`, `?*`, a suffix that may be empty); pieces never have it, since each holds a literal, a class, or `?`s that ask for an exact number of characters or for two at least; and the in-segment NFA finds it in one pass over its states in order, since every edge but a star's loop points to a later state: the pass computes the lengths its wildcards take, one bit for each length below 64 and every length from a tail on.

For the match bit, each element knows as well whether a brace can leave its segment empty with no `*` taking that empty name (`names_dir`): a suffix set with no prefix, star or `?` and an empty suffix; never an affix or pieces; and the in-segment NFA when its entry reaches the exit through splits alone, the same backward pass as satisfiability with every character state off.

### 7.5 Glued pieces

One more NFA of the same states holds every glued piece of the graph (`GlueNfa`): a piece's states, then a fan of ε-edges to the pieces glued after it, and an `Exit` where its segment may end. Nodes are laid out in graph order and a piece is glued only to later ones, so every ε-edge still points to a later state. The sparse graph NFA notes the entry state of each piece a step holds, matches the segment from all of them at once, and continues from the nodes whose exits it reaches. For `match_dir`, the same pass over its states tells each exit whether the wildcards alone take every segment from the entries to it, so a cut pattern proves all-below wherever the copied segments would; the pass through splits alone tells which entries take an empty name to an exit, for the match bit (§6). It may prove more: the pieces a step holds are read in one pass, so two of them can cover a segment together by length, where each copied segment is judged by itself (GLOB_SPEC §15.5).

## 8. Unions

A union's members are factored into one body before the walk (note 01, §5): members that differ only in the literal ending one segment are merged into one member with a brace there, and the rest are the branches of one brace, walked as paths of their own whether or not they cross a separator (§3.1). `N` chains that each compare a name thus become one that compares a suffix set (§7.1), and a union of file names becomes a trie of literal nodes and one literal set (§4.3).

## 9. Thresholds

Every threshold selects a representation; none rejects a pattern. The only limits are the parser's: 64 KiB of pattern and 32 levels of brace nesting.

What a layer enumerates is paid from a *room* of its own, of `max(4W, 64 KiB)` units for a pattern of weight `W` (`graph.rs::room`): the copies of a cut segment (§3.4), the suffix bytes of a product past four times its nodes (§7.1), the bytes the static prefixes read and record (§14.2), the weight of the wildcard paths (§11.1), the bytes of the literal paths (§4.3) and the index's entries (§5). Each pays before it builds, and what its room cannot pay for keeps the pattern's form unexpanded.

| Threshold                            | Value                                   | Past it                                    |
| ------------------------------------ | --------------------------------------- | ------------------------------------------ |
| room (`room`), per kind of expansion | max(4 · weight, 64 KiB)                 | that expansion stops                       |
| joins on the paths read              | 4 · room                                | no chains: the NFA answers                 |
| wildcard chains (`MAX_CHAINS`)       | 64                                      | only the chain index picks them            |
| chains past 64, by one key           | 64                                      | that key asks the NFA                      |
| chains past 64 tried on every call   | 64                                      | no chains: the NFA answers                 |
| chains under one key (`CROWDED`)     | 4                                       | those with another literal go in a table   |
| gated chains (`LINEAR_CHAINS`)       | 10                                      | the chain index selects                    |
| tail comparisons (`MAX_TAIL_CHECKS`) | 4,096                                   | `chain_dir` gives the safe answer          |
| `Small` NFA                          | 64 states (JS 32)                       | `Wide` (Rust) or `Sparse`                  |
| `Wide` NFA (Rust)                    | 4 KiB of rows, 48 literals per position | `Sparse`                                   |
| suffix product                       | 1,024 suffixes, 4 · nodes + room        | `Generic`                                  |
| suffix scan                          | 4 suffixes                              | grouped by last byte                       |
| kept closures                        | 128 KiB                                 | the step closes its set                    |
| in-segment `u64`                     | 64 states (JS 32)                       | a word slice                               |
| wildcard-only cover steps            | 65, one more when sparse (§15.4)        | all-below: `false`                         |
| suffix prefilter set (`mod.rs`)      | 16 branches                             | one suffix, what the branches' tails share |

## 10. The cost of each layer

Each fast path was measured by disabling it alone: Rust, functions and jump targets aligned as in `scripts/bench.mjs`, the bench rows of BENCHMARKS.md, best of three alternating runs (a run against itself moves rows by about 5%). The ratios are off over on, on the rows the change moves most.

| Disabled                            | What runs instead                   | Cost                                                                                                                                     |
| ----------------------------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| chains (§4)                         | the graph NFA for every call        | `is_match` 2.7× geometric mean, 6.1–13.5× on the large ignore lists; single-pattern `match_dir` 1.9–2.9×                                 |
| blocks (§4.2)                       | the NFA for unions with `**/x/**`   | `is_match` 2.2× (ignore-list-40) to 13.8× (global-586)                                                                                   |
| the chain index (§5)                | gates for every union               | `is_match` 1.4× (ignore-list-40) to 7.4× (global-586) on every union of more than ten chains                                             |
| gates (§5)                          | the index for 2–10 chains as well   | mixed-roots `is_match` 1.28×, memory 1.33×                                                                                               |
| `match_dir` from a lone line (§4.4) | an NFA for single patterns as well  | `match_dir` 2.0–2.8×, memory 1.17–1.47×, build 1.04–1.27×                                                                                |
| dense graph NFAs (§6)               | `Sparse` for every graph            | union `match_dir` 1.3× (global-586) to 6.3× (mixed-roots)                                                                                |
| suffix sets (§7.1)                  | `Generic` for every alternation     | `*.{ts,tsx,js,jsx}` 2.0×; global-586 `is_match` 42×, memory 3.7×                                                                         |
| a word of bits up to 64 chains (§5) | the id list past 64 for every index | `is_match` 1.2–2.0× in Rust, 1.04–1.4× in JS, on every indexed union                                                                     |
| kept closures (§7.3)                | the closing step                    | segments with a brace around wildcards (`{foo,bar}*`, `[ab]{c,d}*`): `match_dir` 1.04–1.3×, `is_match` 1.05–1.1×, for 10–18% less memory |

Each layer but the last costs at least a quarter of some bench row when disabled. No bench row holds an in-segment NFA, so kept closures are measured on the two patterns named.

## 11. Complexity

### 11.1 Measures

For a pattern `P`, `|P|` is its length in bytes and `W` its weight (§3.4). A literal weighs its length, a class at most its bytes, a brace at most its bytes with the commas and the braces, any other token one, so `W ≤ |P|`. Under `case_insensitive`, spelling out the cases (§2) can make the body heavier: a letter becomes a class of at most four characters, and a class closes in at most four steps, each adding at most one range for each of its ranges and each run of the case table that range meets. `W` thus stays within a constant times `|P|`, the constant set by the table's 368 runs. For a union of members `P_1, …, P_N`, `|P|` is `Σ |P_i| + N`, and the factored body weighs at most `|P| + 1`, since a merge leaves one member no heavier than the ones it replaces. A path `w` has `n` bytes and at most `n + 1` segments.

The *weight* `ω(e)` of an element bounds what testing it against a segment `u` costs per byte of `u`: one for a literal, an affix, a globstar, a join and a piece (whose test the glue NFA makes); the number of suffixes for a suffix set; the number of positions for pieces; the number of states for an in-segment NFA. A test costs `O((|u| + 1) · ω(e))`: a literal or an affix compares at most `|u|` bytes; a suffix set compares its prefix and then each suffix of the group `u`'s last byte selects, each in at most `|u|` bytes; pieces place each piece at most `|u|` times; an in-segment NFA steps each byte over its states, and the closures it keeps fit 128 KiB, which leaves at most 16 words a state. An element is compiled from one closed segment and weighs `O` of that segment's weight, except a suffix set, whose suffixes take at most four times the segment's weight and a share of the room (§7.1); so the elements of the graph, `ω(G)` together, weigh `O(W)` by Lemma 3.

The bounds count a hash-table operation as `O(1)`, which holds in expectation for keys an adversary does not choose; §11.4 names the tables whose hashes are not keyed.

### 11.2 Compilation

**Theorem 1.** Compiling `P` takes `O(|P| + W log W)` time and `O(|P| + W)` memory.

The theorem is the sum of the lemmas below, one per layer of §2.

**Lemma 1 (parse and factoring).** Parsing takes `O(|P|)` and leaves `O(|P|)` nodes. Factoring a union of total length `L` takes `O(L log L)`.

*Proof.* The parser reads each byte once; a brace of one branch hands its bytes to the enclosing literal (note 01, §2), at most once per level of nesting, so at most 33 times. Factoring hashes each member once, files at most one record per node and sorts the records. A group compares each free member with its head, and each comparison retires the member compared, absorbed or not (note 01, §5.3), so a member is compared at most once, at the cost of its length. ∎

**Lemma 2 (literal ends).** The suffix prefilter takes `O(|P|)`, and the spelling of cases `O(|P| + W log W)`. The static prefixes take `O(W log W)` time and `O(W)` memory.

*Proof.* The spelling reads each literal once and finds each letter's cases by binary search in the case table, and each step of a class's closure reads its ranges and the runs they meet and sorts what it adds with them. `trailing` reads the nodes once from the right, and `suffix_set` copies the shared tail into at most 16 suffixes. The head reader of §14.2 spends one unit of its room `R` on each byte it appends, each separator, each branch of a brace it enters and each branch it looks at; every other step ends a reading or climbs to an enclosing continuation, at most 64 levels up. A reading starts per branch paid for, so there are at most `R + 1` readings, each recording one head. The bytes recorded are counted, and past `R` the reading starts again at the depth limit, which records one head; the heads thus hold `O(R) = O(W)` bytes. `dedupe` sorts them, `O(C log C)` for `C` bytes, and walks the chain of kept prefixes: a failed test removes the chain's top for good, at the cost of its length, and the one test that does not fail costs at most the current head's length. ∎

**Lemma 3 (graph).** The walk takes `O(W)` time and builds a graph of `O(W)` nodes and edges whose elements weigh `O(W)`.

*Proof sketch.* Each node of a walked sequence is visited once, and a crossing brace's subtree is read by `crosses` once per enclosing level, at most 33 times. A visit costs the groups it reaches. After a separator the groups merge into at most three (§3.2: one for the closed segments, and one per boundary of a pending `**/`, the pattern's start or a separator), and a group whose segment is empty differs from another only in its boundary and three flags, so at most 24 such groups exist at once. Groups with text multiply only where a crossing brace copies them into its branches, and the copy is paid from the room (§9) before it is made; past the room the open segments become pieces, which are never copied (§3.4), and every later token added to `c` groups pays `c − 1` units of its weight. Several tails pass through one join before a node follows them or a brace copies them (§3.3), so a node takes one edge, a join one per tail it gathers, and a brace copies one tail per group into each branch or into a shadow. The walk thus makes `O(W)` nodes, edges and copies of tokens, and each closed segment compiles in time linear in its weight: suffix products are bounded before they are built (§7.1), the closures an NFA keeps by 128 KiB (§7.3), the glue NFA by its pieces and their edges (§7.5). ∎

**Lemma 4 (paths).** Enumerating the paths takes `O(W)`. The chains kept weigh at most the room, `O(W)`, together.

*Proof sketch.* Every edge points forward, and every node the edges reach also reaches the accept state, the others being left out (§3.3). Every step of the depth-first walk thus lies on a path the walk completes; charge it to the first path completed below it. The steps charged to a path are its nodes below the place where it leaves the path before. Of those, a wildcard path's nodes that are not joins weigh at least their number, and a literal path's number at most its bytes plus one, and the walk stops once the wildcard paths weigh more than the room together, or the literal paths take more of its bytes. Joins weigh nothing and may follow one another (`{,/}` repeated leaves a run as long as the pattern), so a path could be charged a long run for a few other nodes: `*a`, then `{**/,}` repeated, then `x` has paths that each hold three elements that weigh and a run of joins as long as the pattern. The walk therefore also counts the joins of each path it completes, and stops once they pass four rooms. Every step is then paid for, the nodes that weigh by their budgets and the joins by theirs, and the walk takes `O(R) = O(W)` steps. The joins' budget changes the chains of none of 86,000 random patterns and unions; uncounted, that pattern would take 1.7 seconds to compile at 64 KiB, and it takes under 0.02. Left in, the nodes that reach no end would be entered once per way in: `{,/{,/{,a},}}` repeated to 64 KiB would take 25 million steps, and takes 20,000. ∎

**Lemma 5 (pickers and NFA).** The gates, the chain index and the graph NFA take `O(W log W)` time and `O(W)` memory.

*Proof sketch.* A gate reads a chain's two ends. The index reads each anchored element's strings once, at a cost linear in the element's weight (§5). It files at most the room's entries, and those of the chain that passes it, sorts them and lays them out in a table of twice their number; it sorts the literals it searches for. A `Small` NFA has at most 64 states and a `Wide` one rows within 4 KiB. A `Sparse` one lists each edge once and sorts each position's literal successors, and a literal sits in one list, its one predecessor's (§3.3). ∎

### 11.3 Calls

**Theorem 2.** `is_match(w)` and `match_dir(w)` take `O((n + 1) · W)` time and `O(W)` memory. `static_prefixes` copies `O(W)` bytes.

*Proof.* The prefilter compares at most 16 suffixes with the end of `w`. What follows depends on what compilation kept (§2); each case tests elements against segments, at the cost of §11.1.

- A lone line tests each element on one segment, and the globstar's absorption reads the middle once (§4.1). `match_dir` adds at most 90 tail alignments (`MAX_TAIL_CHECKS`, §4.4), each testing each element on one segment.
- A block tests its first element on each middle segment and, from each, the next elements on the segments that follow, so each element meets each segment at most once; the dot scan moves right only (§4.2).
- The literal set makes `O(log K)` comparisons of at most `n` bytes, and `match_dir` one more search.
- Gates try at most 64 chains, each once. The index makes at most nine lookups per segment it probes, searches a segment with at most one table per lookup and one more, comparing each byte with at most the literals that start with it, `O(W)` bytes, walks a chain at most once in each of its four steps and asks the NFA at most once (§5); the chains weigh `O(W)` together (Lemma 4).
- A dense NFA step tests each active state once and ORs its row. A sparse step enters each position once, binary-searches its literal successors and tests the others, so each element at most once (§6), and runs the glue NFA once over the segment from all the entries it holds (§7.5). A step on segment `u` thus costs `O((|u| + 1) · W)`. `match_dir` adds at most 66 steps on wildcard-only segments, which test no bytes (§15.4).

A call keeps the NFA's sets, the in-segment NFA's and the glue NFA's sets, and the index's picks, each chain once or a few times (§5): `O(W)`. The static prefixes are those of Lemma 2. ∎

The bound is the one a simulation without backtracking cannot avoid, and the one RE2 and Rust's `regex` state. Its constant is the size of the pattern. A 4 KiB path takes 0.66 s per call (Rust) against `{**,a}/` repeated to 57 KiB, and 1.1 s, the most measured, against `k/`, then `{x/,y*,}` repeated to 64 KiB, then `{,/*}`; sixteen 255-byte segments against `{a*,b*}` repeated to 57 KiB take 0.55 ms.

### 11.4 What the bounds assume

The bounds count each hash-table operation as `O(1)`. Three kinds of table hash the keys a pattern decides with a hash an adversary can compute: the graph walk's node and group tables (FNV, `graph.rs`), the chain index (a multiplicative hash of a segment's outer bytes or its polynomial hash, `chain.rs`), and in JS the maps keyed by small integers. Keys chosen to collide make one operation cost up to the table's size, and compilation `O(W²)` at worst. A call's probes of the index stay within Theorem 2, since a probe reads at most the `O(W)` entries. Factoring (Lemma 1) and the static prefixes (Lemma 2) use no hash for their bounds.

The bounds also count the room as `O(W)`, and its floor of 64 KiB (§9) is a constant they hide: a pattern that weighs less than 16 KiB may expand as far as the floor allows. `k/`, then `{x/,y*,}` 32 times, then `{,/*}`, 263 bytes, keeps 577 KB, and a call on a 66-byte path takes 2.6 million instructions; at 519 bytes it keeps 599 KB. Past the floor the cost grows with the pattern again.

`tools/memory-check/tests/scaling.rs` checks the theorems on 32 shapes: four times the pattern, from about 16 KiB to 64 KiB and so above the floor, costs at most five times the memory and eight times the time, and four times the path at most eight times the time.

## 12. Execution in JS

The JS implementation runs the same algorithm on JS strings (`charCodeAt`, `startsWith`, `endsWith`, `indexOf`). A call allocates nothing but what follows: the sets of an in-segment NFA past 32 states and of the glue NFA, and the UTF-8 bytes of a non-ASCII segment that a `?` or a class reads. An ASCII pattern matches the path string as it is: literal comparisons and the absorption of `*` and `**` do not depend on how a character is spelled, and only a `?` or a class reads characters. Where one of them meets a non-ASCII segment, that segment alone is turned into its UTF-8 bytes and read by the character steps of §7.2 and §7.3, as in Rust. A pattern with a non-ASCII character compiles to byte mode outright, which turns the whole path into bytes first. The equivalence of the two modes is fuzzed by `packages/globstar/tests/string-mode.mjs`.

Where the twins differ, they differ in representation only: JS bit sets are int32 words, so its small graph NFA and small in-segment NFA hold 32 states; it has no `Wide` graph NFA (a graph past 32 states is sparse); it finds a suffix group, however few the suffixes, by a binary search of their keys, since a typed table costs V8 more to allocate (about 200 ns) than the search saves; a chain's gate (§5) is `endsWith` on the path for a last literal or an affix's suffix, or the sketch of last bytes for a suffix set, then the path's first character, then `startsWith` on the last segment for an affix with a prefix alone, and is kept for case-sensitive matchers only; and its suffix prefilter compares a set's suffixes one by one, without the sketch of their last bytes (§13.2).

## 13. The suffix prefilter

A *prefilter* for a language `L` is a predicate `A` with `A(w) = 0 ⇒ w ∉ L`; it may accept a `w ∉ L`, and it is cheaper than membership in `L`. The engine's prefilter is a literal suffix every match carries, compared at the end of the path before anything else runs.

### 13.1 Extraction

`segment/mod.rs::trailing` reads the pattern's nodes right to left: a literal contributes its bytes, a separator a `/` unless it is the `/` of a `**/`, and any other node stops the reading. The bytes, reversed, are the suffix; stopping at the first other node is required, since a wildcard or a `**` can produce any bytes. The `/` after a `**` belongs to that `**/`, which absorbs zero segments as well, so the suffix of `a/**/b` is `b` and `**/b` keeps matching `b`.

When the suffix is ε and the pattern ends with a brace of at most 16 branches (`MAX_SUFFIX_SET`), `suffix_set` derives one suffix per branch: the suffix of the nodes before the brace, appended to the branch's own suffix when the branch is all literal, and the branch's own suffix alone otherwise; a branch that gives ε gives up the set. `**/*.{ts,tsx,js}` has the set `{".ts", ".tsx", ".js"}`. A brace of more than 16 branches gets one suffix, the longest its branches' own tails share (the nodes before the brace are not read), or none when they share nothing; its literal branches are grouped by the suffix set of §7.1.

### 13.2 Comparison

`bytes::ends_with_pattern` compares the suffix with the end of the path, last byte first, under the byte rule of the literal engine (note 02, §2): a suffix `/` matches any byte of `Seps`, a separator byte in the suffix matches nothing, and letters fold under `case_insensitive`. Without the first rule, `*/main.ts` would reject `src\main.ts` on Windows.

A set of more than one suffix is first tested against a sketch of their last bytes (`suffix_last`, the low six bits of each, widened by the byte rule above), so a path whose last byte ends none of them is rejected without a comparison.

### 13.3 Soundness

**Proposition 1.** For every pattern `P` and `w ∈ Σ*`, if the prefilter rejects `w` then `w ∉ L(P)`.

*Proof.* Both extraction procedures yield a set `S` such that every `w ∈ L(P)` ends with some `s ∈ S` under the byte rule. The prefilter accepts `w` exactly when `w` ends with some element of `S`. If it rejects `w`, then `w` ends with no element of `S`, so `w ∉ L(P)`. ∎

The prefilter is not applied to `match_dir`: a directory path does not in general end with the pattern's suffix, which lies in the file segment, so the test would reject directories with matches below them.

### 13.4 Suffix rather than prefix

The engine reads from the left, so a prefix mismatch is found at the first differing segment or byte, and a prefix test would repeat that work. A suffix mismatch is found last: the NFA sees the end last, and a chain finds its tail after its head. An end-anchored test at the matcher's entry rejects a mismatched tail in `O(|suffix|)` without entering the engine. This is the common case on a walk, where most paths share the pattern's literal head and differ in the extension.

## 14. Static prefixes

### 14.1 Definition

For a pattern `P` with brace expansions `E(P)` (GLOB_SPEC §10.1), let `head(e)` be the longest literal prefix of the expansion `e` that ends at a segment boundary: every `w ∈ L(e)` starts with it, and either `head(e) = ε`, or every such `w` equals `head(e)` or continues after it with a separator. The static prefixes of `P` are the minimal elements of `{ head(e) : e ∈ E(P) }` under "is a segment-prefix of", an antichain. The separator after a head is not kept, a fully literal pattern is its own prefix, and the expansions of a union are its members'. The heads are bytes in the pattern's spelling: `/` for every separator, and the pattern's case.

### 14.2 Extraction

`segment/mod.rs::static_prefixes` reads the AST left to right, collecting bytes from literals and `/` from separators. A brace in the head is read branch by branch, each followed by what follows the brace, as a continuation rather than a copy. At the first other node (a wildcard, a `**`, a brace the room stops) the bytes are cut back to the last separator before it; a brace that the depth limit stops, and whose branches all start with a separator, ends a whole segment instead. Trailing separators are dropped. Each path through the braces of the head records one head.

Re-reading the continuation once per branch is the only part that can cost more than the pattern: `{a,b}{c,d}…` doubles per brace, and a brace before a long literal re-reads it once per branch. Each byte read, each branch taken and each branch looked at for its first node therefore costs one unit of the room (§9), and braces nest at most 64 deep along one head; past either, the head ends at its last whole segment, a shorter prefix that is still sound. Recording a head costs every byte read to reach it, and these could still sum to the square of the room; past a room of such bytes the reading starts again as if at the depth limit, and the result is the one head before the first brace, which every expansion shares.

With several heads, `dedupe` drops every head a shorter kept one covers (`src` covers `src/a`); the empty head covers all. It reads the heads in byte order, in which the kept heads that are prefixes of the current one form a chain ending at the last of them: only that one may cover the current head, since one before it would have covered it. The kept heads stay in byte order. For the walker, `named_paths` makes the same reading without `dedupe`, and ends an expansion that is literal throughout at its last separator (note 04, §7).

```
src/main.rs        →  { "src/main.rs" }
src/*.ts           →  { "src" }
**/*.ts            →  { "" }
{src,test}/*.rs    →  { "src", "test" }
{src,src/a}/*.rs   →  { "src" }
{a/**,b}/c         →  { "a", "b/c" }
a{b,c}d/x          →  { "abd/x", "acd/x" }
```

### 14.3 Soundness

**Proposition 2.** For every `w ∈ L(P)` there is a static prefix `s` such that `w` starts with `s` at a segment boundary.

*Proof.* Every `w ∈ L(P)` lies in `L(e)` for some expansion `e`, and the reading follows the branches of `e` through the braces of the head. The bytes it keeps come only from literal and separator nodes before the first other node, cut back to a segment boundary, so every `w ∈ L(e)` starts with them. A head cut short by the room is a segment-prefix of `head(e)` and starts every such `w` as well, and `dedupe` drops a head only when a shorter kept head covers it. ∎

## 15. The directory predicate

### 15.1 Definition

GLOB_SPEC §15.2 and §15.5 define, for a pattern `P` and a directory `d`, the three facts `matches(P, d)` (`d ∈ L(P)`, or `d ≠ ""` and `P` names `d · "/"`), `prefix(P, d)` (`matches(P, p)` for some `p` of `below(d)`) and `all_below(P, d)`, and the result as their combination:

```
combine(true,  _,     true)  = DescendAllAndMatch
combine(false, _,     true)  = DescendAll
combine(true,  true,  false) = DescendAndMatch
combine(true,  false, false) = Match
combine(false, true,  false) = Descend
combine(false, false, false) = Pruned
```

`prefix` is over-approximated and `all_below` under-approximated, each on the consumer's safe side. At the root the engine reports `prefix` as true for every pattern. `may_match_below = false`, that is `Pruned` or `Match`, lets a walker that returns files skip the directory; the two `DescendAll…` results let a consumer that excludes files by pattern skip the directory whole.

### 15.2 Realization

A matcher with one chain and at most one globstar answers from the chain (§4.4), and one that keeps the literal set alone answers from the set (§4.3). Every other matcher splits `d` at separators and runs its NFA over the graph (§6); the active set is then classified with the accepting bit and the precomputed `names` and `below` masks (§6):

```
S       ← the state set after the segments of d
matches ← S holds an accepting state, or d ≠ "" and S intersects names
prefix  ← d = "" or S intersects below
all     ← dot and prefix and covers_below(S)
result  ← combine(matches, prefix, all)
```

The chain path and the one-word NFA allocate nothing per call. Past that, Rust allocates the NFA's sets per call and JS keeps them on the matcher.

### 15.3 Negated patterns

A negated pattern answers from the body's verdict (GLOB_SPEC §15.4): `matches`, `all_below` and `prefix` are the opposites of the body's `matches`, `prefix` and `all_below`, but `prefix` stays true at the root. Where every path of `below(d)` is in the body's language, each of them matches the body as a file and as a directory, so none matches the negation. A union refuses a negated member (GLOB_SPEC §16.1), and the walkers route `!`-prefixed patterns into their ignore sets (note 04, §2), so their matchers hold positive patterns only.

### 15.4 All-below

The engine decides `all_below` by simulation. A *wildcard-only* character is one that `?`, `*` and `**` consume and that every literal and class rejects; a wildcard-only path is built from such characters and separators. From the state set that `d` leaves, the simulation feeds wildcard-only segments and requires an accepting state after each:

```
S ← the state set after the segments of d
repeat
    S ← step S over a wildcard-only segment
        (a globstar absorbs it; a Wild consumes it iff its wildcards alone
         accept every non-empty segment; a Lit never does)
    if S holds no accepting state:  return false
    if the states of S that take such a segment did not change:  return true
```

Tokens move right along a sequence or stay on a globstar, so the loop ends within the number of states; it is capped at 65 steps, past which the answer is `false` (GLOB_SPEC §15.5). The states that take a wildcard-only segment decide every later step, so the test is the same in every form of the NFA; a sparse set holds the positions those states left, shows the repeat one step later, and so takes one step more. The bit per `Wild` is the `any_seg` of §7.4. A segment that a brace cut into glued pieces (§3.4) is no element of its own: the pieces a set holds enter the glue NFA at once, and the pass of §7.5 tells each exit whether the wildcards alone accept every name there; the loop fires those nodes, and the answer is at least the one the copied segments would give. On a lone chain the simulation has a closed form (§4.4): the globstar is alive after `d`, every tail element has the bit, and every shorter tail token is alive as well, within the budget of 4,096 element comparisons.

Under `dot = false` the answer is `false` without simulation: `**` does not match a dot-led name, so some `d/.x` escapes.

One case is not provable: branches that split the names by length, `**/?` with `**/??*`, accept every name together, but the rule asks each `Wild` to accept every length on its own and answers `false`. A brace written within one segment (`**/{?,??*}`) is one `Wild` and is proven; union members are not merged there, so `**/?` with `**/??*` keeps two branches, as `{**/?,**/??*}` does, and is not.

### 15.5 Soundness

**Proposition 3 (no false pruning).** For every `P` without a leading `!`, `d` and `w ∈ Σ⁺`, `may_match_below(P, d) = false` implies `d · "/" · w ∉ L(P)`, and `match_dir(P, d) = Pruned` implies `d ∉ L(P)` as well.

*Proof.* `may_match_below` is `prefix`, and `prefix = false` means that no active state can consume a separator and a non-empty continuation to an accepting state, so no path below `d` is accepted. `Pruned` adds `matches = false`, and `matches` holds whenever `d` is accepted, so `d` is not accepted either. ∎

**Proposition 4 (no false cover).** For every `P`, `d` and `s ∈ R`, `match_dir(P, d) ∈ { DescendAll, DescendAllAndMatch }` implies `(d = "" ? s : d · "/" · s) ∈ L(P)`.

*Proof.* Take any `s ∈ R` and the wildcard-only path `s'` of the same shape: the same number of segments, each of as many characters. Every transition a wildcard-only character fires, a non-separator character of `s` fires as well (`dot = true`, so no wildcard is dot-protected), and separators fire the same transitions in both. By induction the state set after `s` contains the state set after `s'`. The simulation visited `s'`, since it covers every shape, and found an accepting state there. A negated pattern `!P` reports the cover where `may_match_below(P, d)` is false, under either `dot`, and by Proposition 3 no path below `d` is then in `L(P)`, so every one matches `!P`. ∎

`!P` prunes below `d` only where `P` reports the cover there, so by Proposition 4 no path below `d` matches `!P`.

Proposition 3 is what a walker relies on when it skips a directory; Proposition 4 is what a consumer that excludes files relies on when it skips one whole.

## 16. Source map

| Rust (`crates/globstar/src/`) | JS (`packages/globstar/src/`) | Role                                                                                                   |
| ----------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------ |
| `engine/segment/mod.rs`       | `engine/segment/index.js`     | the matcher: build, what a call runs (§2), `match_dir` (§15); the literal ends (§13, §14)              |
| `engine/segment/graph.rs`     | `engine/segment/graph.js`     | the elements (§1), the graph walk (§3)                                                                 |
| `engine/segment/chain.rs`     | `engine/segment/chain.js`     | chains, the literal set, `match_dir` from a lone line (§4); the gates and the chain index (§5)         |
| `engine/segment/graph_nfa.rs` | `engine/segment/graph-nfa.js` | the graph NFA and the all-below search (§6, §15.4)                                                     |
| `engine/segment/wild.rs`      | `engine/segment/wild.js`      | what a segment compiles to: affixes, suffix sets, pieces, the in-segment NFA (§7); the glue NFA (§7.5) |
| `engine/segment/bits.rs`      | `engine/segment/bits.js`      | bit sets, the character sets of classes; in Rust, the byte sketch                                      |
| `engine/bytes.rs`             | `utf8.js`                     | the character at a position (`char_at`, `char_before`; `charLength`, `codePoint`) for §7.2 and §7.3    |
| `dir_match.rs`                | `dir-match.js`                | the six results and their three facts (§15.1)                                                          |
| `fold.rs`, `fold_table.rs`    | `fold.js`, `fold-table.js`    | the cases of letters past ASCII, spelled out under `case_insensitive` (§2)                             |

A file is one of the engine's main ideas, and what serves that idea alone is a part of it: the pickers are with the chains they choose, the NFA inside a segment with the other kinds a segment compiles to, the literal ends with the matcher that checks them.

In JS three things are not where Rust has them. A union's call path (the gated scan, the index's walk) is methods of the matcher in `index.js`, where Rust has it in `chain.rs`: as functions beside the index the same code ran 1 to 2% slower on the bench's union rows. And a chain keeps its gate as fields of its own, where Rust has a list of gates beside the chains: the list cost 2 to 3% of a gated union's build. The character reads of §7.2 and §7.3 are in `utf8.js`, beside the path's conversion to bytes, where Rust has them in `engine/bytes.rs`.
