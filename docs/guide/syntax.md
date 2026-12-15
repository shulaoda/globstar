# Pattern basics

A pattern is a path with wildcards in it.

## Cheat sheet

| Write              | Matches                             | Example       |
| ------------------ | ----------------------------------- | ------------- |
| `abc`              | exactly that text                   | `README.md`   |
| `*`                | any text inside one name, even none | `*.ts`        |
| `**`               | any number of folders, even none    | `src/**/*.ts` |
| `?`                | exactly one character               | `file?.txt`   |
| `[abc]`, `[a-z]`   | one character from a set            | `*.[jt]s`     |
| `[!abc]`, `[^abc]` | one character not in the set        | `[!_]*.ts`    |
| `{a,b}`            | one item from a list                | `*.{js,ts}`   |
| `\`                | the next character as it is         | `\*.md`       |
| `!` at the start   | leaves paths out                    | `!*.test.ts`  |

Three rules hold everywhere:

- **The whole path must match.** `*.ts` matches `main.ts` but not `src/main.ts`: a pattern is never searched for inside a path.
- **`/` is the only separator in a pattern**, on every platform. `\` is always an escape.
- **`*` stays inside one name.** Only `**` crosses a `/`.

All examples use the matcher's default [options](./matching.md#options).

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

`**` matches any number of folders, even none, and at the end of a pattern it matches files too. It has to be a whole name, between two `/` or at an end of the pattern.

| Pattern       | Path           | Match? |
| ------------- | -------------- | :----: |
| `src/**/*.ts` | `src/a.ts`     |   ✓    |
| `src/**/*.ts` | `src/a/b/c.ts` |   ✓    |
| `**/*.ts`     | `a.ts`         |   ✓    |
| `**/*.ts`     | `deep/in/a.ts` |   ✓    |
| `src/**.ts`   | `src/a/b.ts`   |   ✗    |

The last row fails because `**` joined to `.ts` is not a whole name, so it acts as a plain `*`.

## `?`: one character

`?` matches exactly one character, never zero, and never a `/`.

| Pattern     | Path         | Match? |
| ----------- | ------------ | :----: |
| `file?.txt` | `file1.txt`  |   ✓    |
| `file?.txt` | `file10.txt` |   ✗    |
| `file?.txt` | `file.txt`   |   ✗    |
| `a?b`       | `a/b`        |   ✗    |

`?` takes a whole character, even one that is several bytes in UTF-8, so `file?.txt` also matches `fileé.txt` and `file汉.txt`.

## `[...]`: one character from a set

| Pattern         | Path          | Match? |
| --------------- | ------------- | :----: |
| `*.[jt]s`       | `app.ts`      |   ✓    |
| `*.[jt]s`       | `app.cs`      |   ✗    |
| `file[0-9].txt` | `file7.txt`   |   ✓    |
| `[!_]*.ts`      | `index.ts`    |   ✓    |
| `[!_]*.ts`      | `_private.ts` |   ✗    |

## `{...}`: one item from a list

| Pattern                 | Path           | Match? |
| ----------------------- | -------------- | :----: |
| `*.{js,ts}`             | `app.ts`       |   ✓    |
| `*.{js,ts}`             | `app.css`      |   ✗    |
| `{src,test}/**/*.ts`    | `test/a.ts`    |   ✓    |
| `{README,CHANGELOG}.md` | `CHANGELOG.md` |   ✓    |
| `app{,.min}.js`         | `app.min.js`   |   ✓    |

An item can hold wildcards, `/` and other braces.

## Leaving paths out

A `!` at the start of a pattern turns it around:

- **In the matcher**, `!*.test.ts` matches every path that `*.test.ts` does not.
- **In a walker's list**, a `!` pattern leaves files out. `["src/**", "!**/*.test.ts"]` finds the files in `src` without the tests.

In a matcher's list, a `!` pattern does not leave paths out ([`!` in a list](./multi-pattern.md#in-a-list)).

globstar counts the whole run of `!` at the start. An odd number turns the pattern around, and an even number cancels out. A `!` anywhere else is plain, even at the start of a brace item.

| Pattern             | Path                | Match? |
| ------------------- | ------------------- | :----: |
| `!*.test.ts`        | `app.test.ts`       |   ✗    |
| `!*.test.ts`        | `app.ts`            |   ✓    |
| `!!*.ts`            | `a.ts`              |   ✓    |
| `!!!*.ts`           | `a.ts`              |   ✗    |
| `src/!important.md` | `src/!important.md` |   ✓    |
| `{!a,b}`            | `!a`                |   ✓    |
| `{!a,b}`            | `a`                 |   ✗    |
| `!(foo)`            | `foo`               |   ✓    |
| `!(foo)`            | `(foo)`             |   ✗    |

`!(foo)` is not an extended glob. It matches every path except `(foo)`. A `!` alone is an error, like the empty pattern `""`.

## Escaping with `\`

`\` makes the next character plain: `\*` matches a real `*`, and `\a` is just `a`. `\/` and a `\` at the end of a pattern are errors.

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

A `]` or `}` with nothing open is already plain, and so is a `!` anywhere but the start. Inside a class, `*`, `?`, `[` and `{` are plain too: `[*]` matches a `*`.

A `[` or `{` must close, so `[a` and `{a` are errors.

::: tip Backslashes in code
In a JavaScript string, `\` is an escape too, so the pattern `\*.md` is written `"\\*.md"` (or `` String.raw`\*.md` ``). In Rust, use a raw string: `r"\*.md"`.
:::

To match a name you did not write, such as a folder name read from disk, pass it through [`escape`](./building-patterns.md#escape) first.

## Not supported

These forms from shells and other libraries are not special in globstar. They still compile, and globstar's own rules decide what they match.

- Extended globs such as `@(a|b)` and `+(x)`.
- POSIX classes such as `[[:alpha:]]`.
- Numeric ranges such as `{1..3}`.
- Regex features such as groups and lookahead.
- Shell expansion such as `~` and `$HOME`.

In an extended glob, `(`, `)`, `@`, `+` and `|` are plain characters, but a `*` or `?` inside is still a wildcard. A brace needs a comma, so `{1..3}` is plain text.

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
