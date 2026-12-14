# Pattern basics

A pattern is a path with wildcards in it. This page shows each part you can write, with examples. The pages after it go deeper into [`**`](./globstar.md), [character classes](./character-classes.md) and [braces](./braces.md).

## Cheat sheet

| Write              | Matches                                            | Example       |
| ------------------ | -------------------------------------------------- | ------------- |
| `abc`              | exactly that text                                  | `README.md`   |
| `*`                | any text inside one name, even none                | `*.ts`        |
| `**`               | any number of folders, even none                   | `src/**/*.ts` |
| `?`                | exactly one character                              | `file?.txt`   |
| `[abc]`, `[a-z]`   | one character from a set                           | `*.[jt]s`     |
| `[!abc]`, `[^abc]` | one character not in the set                       | `[!_]*.ts`    |
| `{a,b}`            | one item from a list                               | `*.{js,ts}`   |
| `\`                | the next character as it is                        | `\*.md`       |
| `!` at the start   | leaves paths out (see [below](#leaving-paths-out)) | `!*.test.ts`  |

Three rules hold everywhere:

- **The whole path must match.** `*.ts` matches `main.ts` but not `src/main.ts`: a pattern is never searched for inside a path.
- **`/` is the only separator in a pattern**, on every platform. `\` is always an escape.
- **`*` stays inside one name.** Only `**` crosses a `/`.

All examples use the matcher's default options. The [options](./matching.md#options) change what `*` does with names that start with `.`, and whether case matters.

## `*`: any text inside one name

`*` matches any run of characters, including none, but it never crosses a `/`.

| Pattern    | Path           | Match? |
| ---------- | -------------- | :----: |
| `*.ts`     | `main.ts`      |   ✓    |
| `*.ts`     | `.ts`          |   ✓    |
| `*.ts`     | `src/main.ts`  |   ✗    |
| `src/*.ts` | `src/main.ts`  |   ✓    |
| `src/*.ts` | `src/lib/a.ts` |   ✗    |
| `foo*bar`  | `foo-bar`      |   ✓    |
| `foo*bar`  | `foo/bar`      |   ✗    |

## `**`: any number of folders

`**` matches whole folders, any number of them, even none. It has to be a whole name, between two `/` or at an end of the pattern.

| Pattern       | Path           | Match? |
| ------------- | -------------- | :----: |
| `src/**/*.ts` | `src/a.ts`     |   ✓    |
| `src/**/*.ts` | `src/a/b/c.ts` |   ✓    |
| `**/*.ts`     | `a.ts`         |   ✓    |
| `**/*.ts`     | `deep/in/a.ts` |   ✓    |
| `src/**.ts`   | `src/a/b.ts`   |   ✗    |

The last row fails because `**` joined to `.ts` is not a whole name, so it is a plain `*`. [The `**` wildcard](./globstar.md) explains this and more.

## `?`: one character

`?` matches exactly one character, never zero, and never a `/`.

| Pattern     | Path         | Match? |
| ----------- | ------------ | :----: |
| `file?.txt` | `file1.txt`  |   ✓    |
| `file?.txt` | `file10.txt` |   ✗    |
| `file?.txt` | `file.txt`   |   ✗    |
| `a?b`       | `a/b`        |   ✗    |

`?` takes one byte. A character such as `é` is two bytes in UTF-8, so one `?` does not match it; see [Matching paths](./matching.md#bytes-not-characters).

## `[...]`: one character from a set

| Pattern         | Path          | Match? |
| --------------- | ------------- | :----: |
| `*.[jt]s`       | `app.ts`      |   ✓    |
| `*.[jt]s`       | `app.cs`      |   ✗    |
| `file[0-9].txt` | `file7.txt`   |   ✓    |
| `[!_]*.ts`      | `index.ts`    |   ✓    |
| `[!_]*.ts`      | `_private.ts` |   ✗    |

[Character classes](./character-classes.md) covers ranges, `!` and `^`, and the characters that are special inside the brackets.

## `{...}`: one item from a list

| Pattern                 | Path           | Match? |
| ----------------------- | -------------- | :----: |
| `*.{js,ts}`             | `app.ts`       |   ✓    |
| `*.{js,ts}`             | `app.css`      |   ✗    |
| `{src,test}/**/*.ts`    | `test/a.ts`    |   ✓    |
| `{README,CHANGELOG}.md` | `CHANGELOG.md` |   ✓    |
| `app{,.min}.js`         | `app.min.js`   |   ✓    |

An item can hold wildcards, `/`, and other braces. [Braces](./braces.md) has the rules.

## Leaving paths out

A `!` at the very start of a pattern turns it around. What that means depends on where you use it:

- **In a walker's list** (`@globstar/walk`, `globstar-walk`), a `!` pattern leaves files out: `["src/**", "!**/*.test.ts"]` finds everything in `src` but the tests. This is the common use; see [Finding files](./walking.md#leave-files-out).
- **As a single pattern in the matcher**, `!` gives the opposite answer: `!*.test.ts` matches every path that `*.test.ts` does not.

| Pattern      | Path          | Match? |
| ------------ | ------------- | :----: |
| `!*.test.ts` | `app.test.ts` |   ✗    |
| `!*.test.ts` | `app.ts`      |   ✓    |

A `!` in a matcher's list does not leave paths out; [Several patterns](./multi-pattern.md#in-a-list) explains why and what to do instead.

## Escaping with `\`

`\` makes the next character plain. `\*` is a real `*`, and `\a` is just `a`.

| Pattern        | Path         | Match? |
| -------------- | ------------ | :----: |
| `\*.md`        | `*.md`       |   ✓    |
| `\*.md`        | `README.md`  |   ✗    |
| `what\?.txt`   | `what?.txt`  |   ✓    |
| `\[draft\].md` | `[draft].md` |   ✓    |
| `[draft].md`   | `d.md`       |   ✓    |
| `\!important`  | `!important` |   ✓    |

Without the escapes, `[draft]` is a class that matches one letter, as the second-to-last row shows.

| To match a plain   | Write      | Why                                    |
| ------------------ | ---------- | -------------------------------------- |
| `*` or `?`         | `\*`, `\?` | they are always wildcards              |
| `[` or `{`         | `\[`, `\{` | they always open a class or a brace    |
| `,` inside a brace | `\,`       | a plain `,` splits the items           |
| `\`                | `\\`       | a plain `\` escapes the next character |
| `!` at the start   | `\!`       | a leading `!` turns the pattern around |

A `]` or `}` with nothing open is already plain, and so is a `!` anywhere but the start.

::: tip Backslashes in code
In a JavaScript string, `\` is an escape too, so the pattern `\*.md` is written `"\\*.md"` (or `` String.raw`\*.md` ``). In Rust, use a raw string: `r"\*.md"`.
:::

### Escaping a whole string {#escape}

To match a name or a path you did not write, such as a folder from the system, let `escape` add the backslashes. It puts a `\` before `* ? [ ] { } , \` and before a `!` at the start, so the result matches that string and nothing else, even as an item of a brace.

```js
import { escape, globstar } from "@globstar/core";

const root = "/work/my[app]";
escape(root); // "/work/my\\[app\\]"
const inRoot = globstar(`${escape(root)}/**/*.ts`);
inRoot("/work/my[app]/src/a.ts"); // true
```

```rust
let root = "/work/my[app]";
let glob = Glob::new(&format!("{}/**/*.rs", globstar::escape(root)))?;
assert!(glob.is_match(b"/work/my[app]/src/main.rs"));
```

On Windows, `\` is a separator in a path, so `escape` writes each one as `/`, and a native path goes in as it is: `escape("C:\\work\\my[app]")` gives `"C:/work/my\\[app\\]"`.

### Moving a pattern to another folder {#split}

A tool may read patterns written from one folder and match them from another, as when each package of a repository lists its files from its own folder. Joining the two as text breaks when the pattern climbs with `..`, because the matcher reads `..` as a plain name: `packages/app/../shared/*.ts` never matches `packages/shared/a.ts`.

`splitPrefix` cuts off the plain path in front, so that you can join it as a path, and gives back the rest of the pattern to put after it:

```js
import path from "node:path";
import { escape, splitPrefix } from "@globstar/core";

function moveTo(dir, pattern) {
  const { negated, prefix, rest } = splitPrefix(pattern);
  return (negated ? "!" : "") + escape(path.posix.normalize(`${dir}/${prefix}`)) + rest;
}

moveTo("packages/app", "../shared/src/**/*.ts"); // "packages/shared/src/**/*.ts"
moveTo("packages/app", "!src/**/*.test.ts"); // "!packages/app/src/**/*.test.ts"
moveTo("packages/app", "src/index.ts"); // "packages/app/src/index.ts"
```

- The cut is at the first part with a wildcard, a class or a brace, so `prefix` is empty for `**/*.ts` and for `{src,lib}/*.ts`. Braces are not expanded.
- A non-empty `prefix` with a `rest` after it ends in `/`, so the parts join back without a `/` added. `path.posix.normalize` keeps that `/`, and `path.posix.join` drops it when `prefix` is empty.
- A `!` at the start comes back as `negated`, so a pattern that leaves files out still leaves them out once moved.

## Edge cases

### Special characters

| Character                | Special when                                 | Otherwise |
| ------------------------ | -------------------------------------------- | --------- |
| `*`, `?`                 | always                                       | –         |
| `[`, `{`                 | always: each opens something that must close | –         |
| `]`, `}`                 | they close an open class or brace            | plain     |
| `,`                      | inside a brace                               | plain     |
| `\`                      | always                                       | –         |
| `!`                      | at the very start of the pattern             | plain     |
| `(`, `)`, `@`, `+`, `\|` | never                                        | plain     |

An opener with no closer is an error: `[a` and `{a` do not compile ([Errors and limits](./errors.md)).

### More about the leading `!`

globstar counts the whole run of `!` at the start. An odd number turns the pattern around; an even number cancels out. A `!` anywhere else is a plain character, and so is one at the start of a brace item.

| Pattern             | Path                | Match? |
| ------------------- | ------------------- | :----: |
| `!!*.ts`            | `a.ts`              |   ✓    |
| `!!!*.ts`           | `a.ts`              |   ✗    |
| `src/!important.md` | `src/!important.md` |   ✓    |
| `{!a,b}`            | `!a`                |   ✓    |
| `{!a,b}`            | `a`                 |   ✗    |
| `!(foo)`            | `foo`               |   ✓    |
| `!(foo)`            | `(foo)`             |   ✗    |

`!(foo)` is not an extglob: it is the opposite of the plain path `(foo)`. A name that starts with `!` is written `\!foo` or `[\!]foo`. Do not write `[!]foo`: the `]` there is a member of the set, the class never closes, and the pattern does not compile.

### The empty pattern

`""` is not a pattern, and neither is `!` alone. Both fail with the error `Empty`.

### Not supported

These forms from shells and other libraries have no special meaning. Each one still compiles, as plain text.

- **Extglobs** such as `@(a|b)`, `+(x)`, `!(x)`: the brackets, `@` and `+` are plain. A `*` or `?` inside is still a wildcard. Write a brace instead: `{a,b}`.
- **Named classes** such as `[[:alpha:]]`: write `[a-zA-Z]`.
- **Ranges in braces** such as `{1..3}`: a brace needs a comma, so this is plain text. Write `{1,2,3}` or `[1-3]`.
- **Regex features**: groups, `\1`, lookahead.
- **Shell expansion**: `~` and `$HOME` are plain. Expand them before you compile.

| Pattern       | Path         | Match? |
| ------------- | ------------ | :----: |
| `+(foo).js`   | `foo.js`     |   ✗    |
| `+(foo).js`   | `+(foo).js`  |   ✓    |
| `*(x).js`     | `abc(x).js`  |   ✓    |
| `[[:alpha:]]` | `a`          |   ✗    |
| `{1..3}.txt`  | `1.txt`      |   ✗    |
| `{1..3}.txt`  | `{1..3}.txt` |   ✓    |
| `~/x`         | `~/x`        |   ✓    |

---

The full rules are in [GLOB_SPEC](https://github.com/shulaoda/globstar/blob/main/references/spec/GLOB_SPEC.md) §4 (special characters and escapes), §7 (`?`, `*`, `/`) and §11 (`!`).
