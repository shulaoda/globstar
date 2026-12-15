# @globstar/core

The matcher. It never touches the disk and has no Node imports, so it runs in Node, Deno, Bun and browsers. It has no dependencies and includes its types. In Node it needs version 22 or newer.

```js
import { globstar, compileMatcher, escape, splitPrefix, DirMatch, GlobError } from "@globstar/core";
```

The types `GlobstarOptions`, `Matcher`, `Split` and `DirMatchValue` are exported too.

## `globstar(patterns, options?)`

Compiles a pattern, or a list of patterns, into a function that tests a path.

```ts
function globstar(
  patterns: string | Iterable<string>,
  options?: GlobstarOptions,
): (path: string) => boolean;
```

```js
const isSource = globstar("src/**/*.ts");
isSource("src/a.ts"); // true

["src/a.ts", "README.md"].filter(globstar("src/**")); // ["src/a.ts"]
```

A list matches a path when any of its patterns does, and a `!` pattern in a list is the error `NegatedInUnion` ([`!` in a list](../../guide/multi-pattern.md#in-a-list)). Throws a [`GlobError`](#globerror) when a pattern does not compile, and a `TypeError` when a pattern is not a string.

## `compileMatcher(patterns, options?)`

Takes the same arguments and returns a `Matcher`, which can also answer questions about folders.

```ts
function compileMatcher(patterns: string | Iterable<string>, options?: GlobstarOptions): Matcher;
```

| Method             | Returns                         | What it does                                                                                      |
| ------------------ | ------------------------------- | ------------------------------------------------------------------------------------------------- |
| `match(path)`      | `boolean`                       | Whether the whole path matches. The same test `globstar()` returns.                               |
| `matchDir(path)`   | a [`DirMatch`](#dirmatch) value | What the patterns mean for a folder. See [Directory matching](../../guide/directory-matching.md). |
| `staticPrefixes()` | `string[]`                      | The fixed start of each pattern, where a walk can begin. An empty one means the top folder.       |

`match` and `matchDir` throw a `TypeError` when the path is not a string.

## Options

```ts
interface GlobstarOptions {
  dot?: boolean; // default true
  caseInsensitive?: boolean; // default false
}
```

| Option            | Default | What it does                                                                            |
| ----------------- | ------- | --------------------------------------------------------------------------------------- |
| `dot`             | `true`  | When `false`, `*`, `?`, `[!…]` and `**` do not match a `.` at the start of a name.      |
| `caseInsensitive` | `false` | When `true`, the ASCII letters match in either case. Other characters must be the same. |

See [Matching paths](../../guide/matching.md#options). An option set to `undefined` keeps its default. An unknown option (`nocase`), a value that is not a boolean (`"false"`), or options that are not an object (`5`) throw a `TypeError`, so a typo never goes unnoticed.

## `escape(text)`

Returns the pattern that matches `text` and nothing else: a `\` goes before each of `* ? [ ] { } , \` and before a `!` at the start. Use it to put a name or a folder you did not write into a pattern.

```ts
function escape(text: string): string;
```

```js
escape("my[app]"); // "my\\[app\\]"
globstar(`${escape("my[app]")}/**`)("my[app]/src/a.ts"); // true
```

Throws a `TypeError` when `text` is not a string. On Windows, where `\` is a separator in a path, each `\` becomes `/`, so a native path goes in as it is. See [Escaping a whole string](../../guide/building-patterns.md#escape).

## `splitPrefix(pattern)`

Cuts a pattern where its first part with a wildcard, a class or a brace starts. `prefix` is the plain path before that part, with the escapes taken out, and `rest` is the pattern from there on. A `!` at the start is read apart, into `negated`.

```ts
interface Split {
  negated: boolean;
  prefix: string;
  rest: string;
}
function splitPrefix(pattern: string): Split;
```

```js
splitPrefix("../shared/src/**/*.ts"); // { negated: false, prefix: "../shared/src/", rest: "**/*.ts" }
splitPrefix("!src/**/*.test.ts"); // { negated: true, prefix: "src/", rest: "**/*.test.ts" }
splitPrefix("src/index.ts"); // { negated: false, prefix: "src/index.ts", rest: "" }
```

The parts give the pattern back: `(negated ? "!" : "") + escape(prefix) + rest` matches what `pattern` does. Braces are not expanded, so `{src,lib}/*.ts` has an empty `prefix`. Throws a `GlobError` when the pattern does not compile, and a `TypeError` when it is not a string. See [Moving a pattern to another folder](../../guide/building-patterns.md#split).

## `DirMatch`

The answers `matchDir` gives, and helpers that read them.

| Value                         | Number | Matches | May match below | Matches all below |
| ----------------------------- | :----: | :-----: | :-------------: | :---------------: |
| `DirMatch.Match`              |   0    |    ✓    |        ✗        |         ✗         |
| `DirMatch.Pruned`             |   1    |    ✗    |        ✗        |         ✗         |
| `DirMatch.Descend`            |   2    |    ✗    |        ✓        |         ✗         |
| `DirMatch.DescendAndMatch`    |   3    |    ✓    |        ✓        |         ✗         |
| `DirMatch.DescendAll`         |   4    |    ✗    |        ✓        |         ✓         |
| `DirMatch.DescendAllAndMatch` |   5    |    ✓    |        ✓        |         ✓         |

| Helper                             | Returns   | What it says                                                                        |
| ---------------------------------- | --------- | ----------------------------------------------------------------------------------- |
| `DirMatch.matches(d)`              | `boolean` | The folder's own path matches.                                                      |
| `DirMatch.mayMatchBelow(d)`        | `boolean` | Something inside may match. `false` is certain.                                     |
| `DirMatch.matchesAllBelow(d)`      | `boolean` | Everything inside matches. `true` is certain. With `dot: false` it is never `true`. |
| `DirMatch.from(matches, may, all)` | a value   | The value with these three facts.                                                   |

```js
const exclude = compileMatcher(["**/node_modules/**", "**/*.log"]);
DirMatch.matchesAllBelow(exclude.matchDir("node_modules")); // true
```

Everything inside `node_modules` is left out, so a walker can skip the folder without reading it.

The numbers are also exported as `MATCH`, `PRUNED`, `DESCEND`, `DESCEND_AND_MATCH`, `DESCEND_ALL` and `DESCEND_ALL_AND_MATCH`.

## `GlobError`

Thrown when a pattern does not compile.

| Field     | Type     | Set for                                                                                                            |
| --------- | -------- | ------------------------------------------------------------------------------------------------------------------ |
| `name`    | `string` | every error: `"GlobError"`                                                                                         |
| `kind`    | `string` | every error: `"UnterminatedClass"`, `"InvalidRange"`, …                                                            |
| `message` | `string` | every error                                                                                                        |
| `at`      | `number` | `UnterminatedClass`, `UnterminatedBrace`, `InvalidRange` and `EscapedSeparator`: the byte where the problem starts |
| `len`     | `number` | `TooLong`: the pattern's length in bytes                                                                           |
| `max`     | `number` | `TooLong` and `BraceNestingTooDeep`: the limit                                                                     |
| `low`     | `number` | `InvalidRange`: the first end of the range, as a code point                                                        |
| `high`    | `number` | `InvalidRange`: the second end                                                                                     |
| `index`   | `number` | an error in a list: which pattern, counting from 0                                                                 |
| `pattern` | `string` | `NegatedInUnion`: the negated pattern                                                                              |

```js
try {
  globstar("src/[a");
} catch (err) {
  if (!(err instanceof GlobError)) throw err;
  err.kind; // "UnterminatedClass"
  err.at; // 4
}
```

`JSON.stringify(err)` keeps the name, the kind, the message and the fields. [Errors and limits](../../guide/errors.md) lists every kind with an example. The limits are exported as `MAX_PATTERN_LEN` (65,536) and `MAX_BRACE_NESTING` (32).
