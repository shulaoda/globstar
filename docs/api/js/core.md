# @globstar/core

The matcher. It tests paths as strings and never touches the disk, so it runs in Node, Deno, Bun and browsers. It has no dependencies and includes its types. In Node it needs version 22 or newer.

```sh
npm install @globstar/core
```

```ts
import {
  globstar,
  compileMatcher,
  escape,
  splitPrefix,
  DirMatch,
  GlobError,
  type GlobstarOptions,
  type Matcher,
  type DirMatchValue,
  type Split,
} from "@globstar/core";
```

## `globstar()`

Compiles patterns into a function that tests a path.

```ts
function globstar(
  patterns: string | Iterable<string>, // one pattern, or a list
  options?: GlobstarOptions,
): (path: string) => boolean;
```

- A list matches a path when any of its patterns does. It cannot hold a `!` pattern: see [`!` in a list](../../guide/multi-pattern.md#in-a-list).
- Throws a [`GlobError`](#globerror) when a pattern does not compile, and a `TypeError` when a pattern or a path is not a string.

```js
const isSource = globstar("src/**/*.ts");
isSource("src/a.ts"); // true
isSource("README.md"); // false

["src/a.ts", "docs/b.md", "c.md"].filter(globstar(["src/**", "docs/**"]));
// ["src/a.ts", "docs/b.md"]
```

## `compileMatcher()`

Compiles patterns as `globstar()` does, into a `Matcher` that can also answer questions about folders.

```ts
function compileMatcher(
  patterns: string | Iterable<string>, // as in globstar()
  options?: GlobstarOptions,
): Matcher;

interface Matcher {
  match(path: string): boolean;
  matchDir(path: string): DirMatchValue;
  staticPrefixes(): string[];
}
```

| Method             | Returns                                                                                                                                                             |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `match(path)`      | Whether the whole path matches. The same test `globstar()` returns.                                                                                                 |
| `matchDir(path)`   | What the patterns mean for a folder, as a [`DirMatch`](#dirmatch) value. The path has no trailing `/`. See [Directory matching](../../guide/directory-matching.md). |
| `staticPrefixes()` | The fixed start of each pattern, where a walk can begin. `""` is the top folder.                                                                                    |

It throws as `globstar()` does, and `match` and `matchDir` throw a `TypeError` when the path is not a string.

```js
const matcher = compileMatcher(["src/**/*.ts", "docs/*.md"]);
matcher.match("src/lib/a.ts"); // true
DirMatch.mayMatchBelow(matcher.matchDir("src")); // true: go in
DirMatch.mayMatchBelow(matcher.matchDir("dist")); // false: skip it
matcher.staticPrefixes(); // ["docs", "src"]
```

## `GlobstarOptions`

```ts
interface GlobstarOptions {
  dot?: boolean;
  caseInsensitive?: boolean;
}
```

| Option            | Default | What it does                                                                            |
| ----------------- | ------- | --------------------------------------------------------------------------------------- |
| `dot`             | `true`  | When `false`, `*`, `?`, `[!…]` and `**` do not match a `.` at the start of a name.      |
| `caseInsensitive` | `false` | When `true`, the ASCII letters match in either case. Other characters must be the same. |

An option set to `undefined` keeps its default. An unknown option (`nocase`), a value that is not a boolean (`"false"`), or options that are not an object (`5`) throw a `TypeError`. See [Matching paths](../../guide/matching.md#options).

## `escape()`

Returns the pattern that matches `text` and nothing else. Use it to put a name or a folder you did not write into a pattern.

```ts
function escape(text: string): string;
```

- A `\` goes before each of `* ? [ ] { } , \`, and before a `!` at the start.
- On Windows, where `\` is a separator in a path, each `\` becomes `/`, so a native path goes in as it is.
- Throws a `TypeError` when `text` is not a string.

```js
escape("my[app]"); // "my\\[app\\]"
globstar(`${escape("my[app]")}/**`)("my[app]/src/a.ts"); // true
```

See [Escaping a whole string](../../guide/building-patterns.md#escape).

## `splitPrefix()`

Cuts a pattern where its first part with a wildcard, a class or a brace starts.

```ts
function splitPrefix(pattern: string): Split;

interface Split {
  negated: boolean; // true for a negated pattern, like !src/*
  prefix: string; // the plain path before the cut, with the escapes taken out
  rest: string; // the pattern from the cut on
}
```

- The parts give the pattern back: `(negated ? "!" : "") + escape(prefix) + rest` matches what `pattern` does.
- Braces are not expanded, so `{src,lib}/*.ts` has an empty `prefix`.
- Throws a [`GlobError`](#globerror) when the pattern does not compile, and a `TypeError` when it is not a string.

```js
splitPrefix("../shared/src/**/*.ts");
// { negated: false, prefix: "../shared/src/", rest: "**/*.ts" }

splitPrefix("!src/**/*.test.ts");
// { negated: true, prefix: "src/", rest: "**/*.test.ts" }

splitPrefix("src/index.ts");
// { negated: false, prefix: "src/index.ts", rest: "" }
```

See [Moving a pattern to another folder](../../guide/building-patterns.md#split).

## `DirMatch`

`matchDir` returns a number from 0 to 5. Each number stands for three facts about a folder, and `DirMatch` names the numbers and reads the facts.

```ts
type DirMatchValue = 0 | 1 | 2 | 3 | 4 | 5;

const DirMatch: {
  Match: 0;
  Pruned: 1;
  Descend: 2;
  DescendAndMatch: 3;
  DescendAll: 4;
  DescendAllAndMatch: 5;

  matches(d: DirMatchValue): boolean;
  mayMatchBelow(d: DirMatchValue): boolean;
  matchesAllBelow(d: DirMatchValue): boolean;
  from(matches: boolean, mayBelow: boolean, allBelow: boolean): DirMatchValue;
};
```

| Value                | `matches` | `mayMatchBelow` | `matchesAllBelow` |
| -------------------- | :-------: | :-------------: | :---------------: |
| `Match`              |     ✓     |        ✗        |         ✗         |
| `Pruned`             |     ✗     |        ✗        |         ✗         |
| `Descend`            |     ✗     |        ✓        |         ✗         |
| `DescendAndMatch`    |     ✓     |        ✓        |         ✗         |
| `DescendAll`         |     ✗     |        ✓        |         ✓         |
| `DescendAllAndMatch` |     ✓     |        ✓        |         ✓         |

| Helper                              | What it says                                                                        |
| ----------------------------------- | ----------------------------------------------------------------------------------- |
| `matches(d)`                        | The folder's own path matches.                                                      |
| `mayMatchBelow(d)`                  | Something inside may match. `false` is certain.                                     |
| `matchesAllBelow(d)`                | Everything inside matches. `true` is certain. With `dot: false` it is never `true`. |
| `from(matches, mayBelow, allBelow)` | The value with these three facts.                                                   |

```js
const exclude = compileMatcher(["**/node_modules/**", "**/*.log"]);
DirMatch.matchesAllBelow(exclude.matchDir("node_modules")); // true: skip it
```

The numbers are also exported as `MATCH`, `PRUNED`, `DESCEND`, `DESCEND_AND_MATCH`, `DESCEND_ALL` and `DESCEND_ALL_AND_MATCH`.

## `GlobError`

Thrown when a pattern does not compile. `kind` names the problem, and the other fields are set only for the kinds that have them.

```ts
class GlobError extends Error {
  name: "GlobError";
  kind:
    | "Empty"
    | "TooLong"
    | "UnterminatedClass"
    | "UnterminatedBrace"
    | "TrailingBackslash"
    | "EscapedSeparator"
    | "BraceNestingTooDeep"
    | "InvalidRange"
    | "EmptyPatternSet"
    | "NegatedInUnion";
  at?: number; // where the problem starts, as a string index
  len?: number; // TooLong: the pattern's length in bytes
  max?: number; // TooLong and BraceNestingTooDeep: the limit
  low?: number; // InvalidRange: the first end of the range, as a code point
  high?: number; // InvalidRange: the second end
  index?: number; // an error in a list: which pattern, counting from 0
  pattern?: string; // NegatedInUnion: the negated pattern
}

const MAX_PATTERN_LEN: 65536; // the longest pattern, in bytes
const MAX_BRACE_NESTING: 32; // how deep braces may nest
```

`at` is set for `UnterminatedClass`, `UnterminatedBrace`, `InvalidRange` and `EscapedSeparator`. `JSON.stringify(err)` keeps the name, the kind, the message and the fields that are set.

```js
try {
  globstar("src/[a");
} catch (err) {
  if (!(err instanceof GlobError)) throw err;
  err.kind; // "UnterminatedClass"
  err.at; // 4
}
```

[Errors and limits](../../guide/errors.md) explains each kind with an example.
