# Several patterns

The matcher and the walkers take a list of patterns as well as a single one (in Rust, through `Glob::union` and `Walk::from_patterns`). A list compiles into one matcher, which is faster than testing the patterns one by one.

## A list means "any of these"

A path matches a list when it matches at least one pattern in it.

::: code-group

```js [JavaScript]
import { globstar } from "@globstar/core";

const isDocs = globstar(["**/*.md", "docs/**"]);
isDocs("README.md"); // true
isDocs("docs/assets/logo.svg"); // true
isDocs("src/index.ts"); // false
```

```rust [Rust]
use globstar::Glob;

let is_docs = Glob::union(["**/*.md", "docs/**"])?;
assert!(is_docs.is_match(b"README.md"));
assert!(is_docs.is_match(b"docs/assets/logo.svg"));
assert!(!is_docs.is_match(b"src/index.ts"));
```

:::

| Patterns            | Path         | Match? |
| ------------------- | ------------ | :----: |
| `src/**` `tests/**` | `tests/a.ts` |   ✓    |
| `src/**` `tests/**` | `docs/a.md`  |   ✗    |
| `*.js` `*.ts`       | `app.ts`     |   ✓    |

The matcher says whether a path matches, not which pattern matched it. A pattern that appears twice counts once.

## `!` in a list {#in-a-list}

**In a walker**, a `!` pattern leaves files out, as in most glob tools:

```js
import { glob } from "@globstar/walk";

// the files in src, without the tests
await glob(["src/**", "!**/*.test.ts"]);
```

**In the matcher**, a list cannot hold a `!` pattern. `compileMatcher(["src/**", "!**/*.test.ts"])` throws `NegatedInUnion`, and so does `Glob::union` in Rust.

A list matches a path when any of its patterns does. `!**/*.test.ts` matches every path that is not a test file, so in this list it would add `lib/a.ts` instead of leaving the tests out.

A single pattern can still start with `!`, as in `compileMatcher("!**/*.test.ts")`.

To leave paths out with the matcher, compile two matchers and combine them:

::: code-group

```js [JavaScript]
import { compileMatcher } from "@globstar/core";

const include = compileMatcher(["src/**"]);
const exclude = compileMatcher(["**/*.test.ts"]);
const keep = (path) => include.match(path) && !exclude.match(path);

keep("src/a.ts"); // true
keep("src/a.test.ts"); // false
keep("lib/b.js"); // false
```

```rust [Rust]
use globstar::Glob;

let include = Glob::union(["src/**"])?;
let exclude = Glob::union(["**/*.test.ts"])?;
let keep = |path: &[u8]| include.is_match(path) && !exclude.is_match(path);

assert!(keep(b"src/a.ts"));
assert!(!keep(b"src/a.test.ts"));
assert!(!keep(b"lib/b.js"));
```

:::

The walkers do exactly this, and one thing more: a folder that `exclude` matches leaves out everything inside it. See [Finding files](./walking.md#leave-files-out).

## Folders and starting points

`matchDir` and `staticPrefixes` work on the whole list, not pattern by pattern.

- A folder **matches** when any pattern matches it.
- A folder **may hold matches** when any pattern may match something inside it.
- A folder is **covered** when every path inside it matches, by one pattern or several. globstar may miss a cover, but it never reports a wrong one.

| Patterns            | Folder | Verdict              | Why                                         |
| ------------------- | ------ | -------------------- | ------------------------------------------- |
| `src/**` `tests/**` | `lib`  | `Pruned`             | no pattern matches anything in `lib`        |
| `src/**` `tests/**` | `src`  | `DescendAllAndMatch` | `src/**` matches `src` and everything in it |
| `a/*`               | `a`    | `Descend`            | only the names right inside `a` match       |
| `a/*` `a/*/**`      | `a`    | `DescendAll`         | together they match everything inside `a`   |

`staticPrefixes()` gives the fixed start of each pattern, so a walk can begin there:

```js
compileMatcher(["src/*.ts", "docs/*.md"]).staticPrefixes(); // ["docs", "src"]
compileMatcher(["src/*.ts", "**/*.md"]).staticPrefixes(); // [""]: the top folder, which holds src too
```

A start keeps the pattern's spelling. With `caseInsensitive: true`, `SRC/*.ts` starts at `SRC`, which a case-sensitive disk may not have.

[Directory matching](./directory-matching.md) explains `matchDir`.

## Errors

- An empty list is an error: `EmptyPatternSet`.
- If one pattern does not compile, the whole list fails, and the error says which pattern: JavaScript adds `index` to the error, and Rust returns `InMember { index, error }`.
- Patterns in a list do not share a size limit: a list of patterns that each compile always compiles.
