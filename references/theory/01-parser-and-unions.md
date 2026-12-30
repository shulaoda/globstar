# 01. The Parser and Unions

A pattern enters the library as text and leaves this stage as one AST, which the engine selection of §4 hands to one of two engines. A union of several patterns leaves it as one AST as well, its members factored into one body (§5). Source: `crates/globstar/src/parse/`, `union.rs` and `lib.rs`; JS `packages/globstar/src/parse/`, `union.js` and `glob.js`.

## 1. The AST

```
Node ::= Concat(Node*) | Literal(bytes) | Separator | AnyChar | Star | Globstar
       | Class(negated, ranges) | Brace(Node+)
Ast  ::= (body: Node, negated: bool)
```

A `Concat` holds two or more nodes, or none for an empty brace branch; a sequence of one node is that node. A `Literal` holds the bytes of a run of literal characters, escapes resolved. A `Class` holds its ranges of characters, a single character as a range of one. A `Brace` holds one node per branch. `Globstar` is a `**` that owns a segment (GLOB_SPEC §9.1); a `**` beside text is a `Star`.

## 2. Parsing

`parse/mod.rs::parse` is one left-to-right pass over the bytes of the pattern.

1. A pattern longer than 65,536 bytes is `TooLong`.
2. The leading run of `!` is counted; `Ast::negated` is its parity. A pattern that is nothing but `!` is `Empty` (GLOB_SPEC §4.3).
3. `parse_sequence` reads the body. Literal bytes accumulate in a buffer that is flushed as one `Literal` before any other node. `\` takes the next byte as a literal (`TrailingBackslash` at the end, `EscapedSeparator` before `/`). `/` is a `Separator`, `?` an `AnyChar`. A run of `*` is one `Star`, except a run of exactly two, which `double_star` decides (§2.1). `[` opens `parse_class`, `{` opens `parse_brace`.
4. Inside a brace, `,` ends a branch and `}` ends the brace; outside one, both are literal bytes (GLOB_SPEC §4.1).

`parse_class` reads a `!` or `^` after the `[` as negation, takes a `]` in first position as a member (GLOB_SPEC §8.5), reads `a-b` as a range (`InvalidRange` when `b < a`), resolves `\X` to the member `X`, and reports `UnterminatedClass` at a `/` or at the end of the input (GLOB_SPEC §8.2).

`parse_brace` reads branches with `parse_sequence` at depth one more; a depth past 32 is `BraceNestingTooDeep`, and an input that ends before `}` is `UnterminatedBrace`. A brace with one branch is not a brace (GLOB_SPEC §10.4): its `{`, the branch's bytes and its `}` go back into the enclosing literal buffer, and the branch's non-literal nodes, if any, are spliced in between.

Each scope is read to its own closer without regard to the enclosing text, which gives the readings of GLOB_SPEC §4.4.

### 2.1 Deciding a `**`

A `**` is a globstar when a separator or an edge of the pattern lies on both sides of it, and a star otherwise (GLOB_SPEC §9.1). The parser decides what it can see: a `**` with text before it (any node but a separator or a brace) or text after it (any byte but `/`, `{`, the end, or `,` and `}` inside a brace) is a `Star`. Every other `**` is a `Globstar` node, and the graph walk of the segment engine (note 03, §3.2) decides it again per brace expansion, since beside a brace the neighbor depends on the branch.

A `**/**`, where both are globstars in every expansion, is folded into one as it is read: the second `**` is dropped, and the `/` before it, when the nodes so far end in `Globstar, Separator` with a separator or the pattern start before them, and a `/` or the end follows.

### 2.2 Negation

The leading `!` is read at the level of the predicate: `match(!P, w) = ¬match(P, w)`. The language of `P` is unchanged, and no automaton for the complement is built. (The bash extglob `!(p)` would require one, and its construction passes through a deterministic automaton of up to `2^{|p|}` states; the dialect therefore has no negation below the whole pattern.) `Glob::is_match` computes the body's answer and inverts it; `match_dir` of a negated pattern turns the body's answer around: the exact `matches`, `may_match_below` at the root and where the body's `matches_all_below` is false, and `matches_all_below` where the body's `may_match_below` is false (GLOB_SPEC §15.4).

## 3. Three empty things

- **The empty pattern.** The string of length zero, or one that is all `!`, is `Empty`.
- **The empty string ε.** A member of `L(*)`, `L(**)` and `L({a,})`.
- **The empty language ∅.** No pattern denotes it, except on Windows, where `\ ∈ Seps` and a literal or class `\` matches no separator: `\\` and `[\\]` match nothing (GLOB_SPEC §4.2, §8.2). The segment engine keeps such a segment as an element that takes no segment (note 03, §7). An expansion with an escaped `\` among the literal bytes it begins with has no static prefix; one with it after a wildcard or a class keeps the prefix of its head, which is still sound (GLOB_SPEC §17).

## 4. Engine selection

`lib.rs::Glob::from_body` chooses the engine by the body:

- a body whose nodes are literals and separators only (`Node::to_literal_bytes`) is the literal engine's (note 02), with its bytes joined by `/`, unless `case_insensitive` is set and it holds a letter past ASCII with other cases, which only the segment engine spells out (note 03, §2);
- every other body is the segment engine's (note 03).

The two options, `dot` and `case_insensitive`, are parameters of the engine and are not consulted while parsing (GLOB_SPEC §3).

## 5. Unions

### 5.1 Members

`Glob::union_with` parses each member in turn. A member given twice is parsed once (a set of the texts, kept only for a list of more than one). A member that does not parse raises `InMember { index, error }`, with the index counting every member given; a negated member raises `NegatedInUnion`. An empty list raises `EmptyPatternSet`; one member leaves its own body; several are factored by `union.rs::factor_branches` into one body, which the engine selection of §4 then treats as a pattern.

The JS `compileMatcher` does the same with a list, and its errors carry the index themselves. A string is one pattern, and only there does a leading `!` invert the answer.

### 5.2 Factoring

`factor_branches` turns the members' sequences into one body: members apart in the literal ending one segment become one member with a brace of those literals there (§5.3), and the members are then the branches of one brace, or the one member left is the body. Nothing is lifted out of the brace: the engine's walk (note 03, §3) shares what members have in common, so a union of file names is a trie of literal nodes and one literal set either way, and `N` chains that each compare a name become one that compares a suffix set once their members merge.

### 5.3 Merging segments

The merge takes the members made only of literals, separators and the wildcards `*`, `?` and `**`, with at least one wildcard. A member is hashed in one pass: its hash is the sum of its node hashes, each mixed with its position, so the hash of the member with one node masked is that sum less the node's term. For each segment that ends in a literal, the member records (segment index, that masked hash, member, node). The records are sorted by segment (deepest first), hash and member; the members of one (segment, hash) group are compared node by node with the first of them that is still free (`same_but`), and those that agree are merged into it: its literal becomes a brace of all their literals, and the others are dropped. A member takes part in one merge at most, the deepest it fits, as the head or as one absorbed; one compared with a head it does not fit, which only a collision of the hash puts in its group, takes part in none. The hash is 32 bits wide and the same in both implementations, bit for bit, so a collision groups the same members in each.

Examples: `**/a/**` with `**/b/**` gives `**/{a,b}/**`; `**/*.log` with `**/*.tmp` gives `**/*{.log,.tmp}`; `src/**/*.ts` with `tests/**/*.ts` gives `{src,tests}/**/*.ts`.

## 6. Complexity

Parsing is one pass, linear in the pattern. Factoring hashes each member in one pass and sorts the records, `O(L log L)` for members of total length `L`; each comparison retires the member compared, so the comparisons cost `O(L)` together, whatever the hash does (note 03, Lemma 1).

## 7. Source map

| Symbol                                                                         | File                            |
| ------------------------------------------------------------------------------ | ------------------------------- |
| `parse`, `Parser::parse_sequence`, `double_star`, `parse_class`, `parse_brace` | `parse/mod.rs`                  |
| `Node`, `CharClass`, `Ast`, `Node::to_literal_bytes`                           | `parse/ast.rs`                  |
| `Glob::new_with`, `Glob::union_with`, `Glob::from_body`                        | `lib.rs`                        |
| `factor_branches`, `member_hash`, `same_but`                                   | `union.rs`                      |
| `compileMatcher`, `buildEngine`, `makeMatcher`                                 | `packages/globstar/src/glob.js` |
