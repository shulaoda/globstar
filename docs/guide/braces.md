# Braces

A brace such as `{js,ts}` lists choices. The pattern matches when any one choice fits.

## What a brace means

Write the pattern out once for each item in the brace. The pattern matches a path when at least one of those patterns does.

- `*.{js,ts}` is `*.js` or `*.ts`.
- `{src,test}/**/*.ts` is `src/**/*.ts` or `test/**/*.ts`.
- Two braces give every pair: `{a,b}{c,d}` is `ac`, `ad`, `bc` or `bd`.

A `!` at the start applies to the whole pattern: `!{a,b}` matches every path that is neither `a` nor `b`.

| Pattern                 | Path           | Match? |
| ----------------------- | -------------- | :----: |
| `*.{js,ts}`             | `app.js`       |   ✓    |
| `*.{js,ts}`             | `app.css`      |   ✗    |
| `*.{js,ts}`             | `src/app.js`   |   ✗    |
| `{README,CHANGELOG}.md` | `CHANGELOG.md` |   ✓    |
| `*.{spec,test}.{js,ts}` | `a.test.ts`    |   ✓    |
| `*.{spec,test}.{js,ts}` | `a.js`         |   ✗    |
| `{src,test}/**/*.ts`    | `test/x.ts`    |   ✓    |
| `{src,test}/**/*.ts`    | `docs/x.ts`    |   ✗    |

The `src/app.js` row fails because `*.js` does not cross a `/`.

## Items can hold anything

An item can hold wildcards, a `/`, or another brace.

| Pattern                              | Path                 | Match? |
| ------------------------------------ | -------------------- | :----: |
| `{*.md,docs/**}`                     | `README.md`          |   ✓    |
| `{*.md,docs/**}`                     | `docs/img/logo.svg`  |   ✓    |
| `{src/{components,pages},lib}/*.tsx` | `src/pages/Home.tsx` |   ✓    |
| `{src/{components,pages},lib}/*.tsx` | `lib/x.tsx`          |   ✓    |
| `{src/{components,pages},lib}/*.tsx` | `src/x.tsx`          |   ✗    |

## Empty items

An item can be empty, which makes a part optional: `{,.min}` is nothing or `.min`.

| Pattern                     | Path           | Match? |
| --------------------------- | -------------- | :----: |
| `app{,.min}.js`             | `app.js`       |   ✓    |
| `app{,.min}.js`             | `app.min.js`   |   ✓    |
| `.env{,.local,.production}` | `.env.local`   |   ✓    |
| `.env{,.local,.production}` | `.env.test`    |   ✗    |
| `{,src/}index.ts`           | `src/index.ts` |   ✓    |

## A brace needs a comma

A brace with no comma is plain text: `{src}` is the five characters `{`, `s`, `r`, `c`, `}`. This is also why ranges such as `{1..3}` are plain text: there are no ranges. Write `{1,2,3}` or `[1-3]` instead.

| Pattern       | Path         | Match? |
| ------------- | ------------ | :----: |
| `{src}/*.ts`  | `{src}/a.ts` |   ✓    |
| `{src}/*.ts`  | `src/a.ts`   |   ✗    |
| `{1..3}.txt`  | `1.txt`      |   ✗    |
| `{1,2,3}.txt` | `2.txt`      |   ✓    |

Bash and picomatch read `{a}` the same way. globset, doublestar and the Rust fast-glob crate read it as a group, where it matches `a`; see [Compared with other tools](./compared.md#braces).

## Edge cases

### Unclosed braces and plain `}`

Every `{` opens a brace, and the brace must close: `{a,b` and `src/{a,b/*.ts` do not compile (`UnterminatedBrace`). A `}` with nothing open is plain, so `{a,b}}` matches `a}` and `b}`.

| Pattern   | Path    |           Match?           |
| --------- | ------- | :------------------------: |
| `{a,b}}`  | `a}`    |             ✓              |
| `{a,b`    |         | error: `UnterminatedBrace` |
| `\{a,b\}` | `{a,b}` |             ✓              |

To match a name that holds a brace with a comma, escape the `{`. To put a plain `,` in an item, escape it: `{a\,b,c}` matches `a,b` and `c`.

### `!` inside a brace

The `!` that turns a pattern around is read before the brace. A `!` at the start of an item is plain, so `{!a,b}` matches `!a` and `b`, and not `a`.

### Braces and `**`

Each item is judged on its own, so a `**` in one item does not affect another. Whether a `**` next to a brace crosses folders is decided once the brace is written out; see [`**` next to a brace](./globstar.md#next-to-a-brace).

| Pattern                     | Path         | Match? |
| --------------------------- | ------------ | :----: |
| `{src/**/*.ts,lib/**/*.js}` | `src/a/b.ts` |   ✓    |
| `{src/**/*.ts,lib/**/*.js}` | `lib/c.ts`   |   ✗    |

### Size

Braces cost little. globstar does not write the choices out to match a path, so a brace with thousands of items, or many braces in a row, compiles quickly and stays small. The only limits are the pattern's length (64 KiB) and how deep braces nest inside each other (32 levels; braces side by side do not count). See [Errors and limits](./errors.md#limits).

---

The full rules are in [GLOB_SPEC](https://github.com/shulaoda/globstar/blob/main/references/spec/GLOB_SPEC.md) §10.
