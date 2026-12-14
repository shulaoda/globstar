# Recursive wildcard

`**` matches any number of folders, even none. It is the only wildcard that crosses a `/`.

## Common forms

| Pattern              | Means                                         |
| -------------------- | --------------------------------------------- |
| `**/*.ts`            | every `.ts` file, at any depth                |
| `src/**/*.ts`        | every `.ts` file under `src`                  |
| `src/**`             | everything under `src` (but not `src` itself) |
| `**/node_modules/**` | everything inside any `node_modules` folder   |
| `**/README.md`       | every `README.md`, at any depth               |

| Pattern            | Path                       | Match? |
| ------------------ | -------------------------- | :----: |
| `src/**/*.ts`      | `src/index.ts`             |   ✓    |
| `src/**/*.ts`      | `src/a/b/c.ts`             |   ✓    |
| `src/**/*.ts`      | `lib/a.ts`                 |   ✗    |
| `src/**/test/*.ts` | `src/test/a.ts`            |   ✓    |
| `src/**/test/*.ts` | `src/a/b/test/c.ts`        |   ✓    |
| `src/**/test/*.ts` | `src/test/a/b.ts`          |   ✗    |
| `**`               | `.github/workflows/ci.yml` |   ✓    |

In the first row `**` matches no folder at all. The `src/test/a/b.ts` row fails because the `*` after `test/` still matches inside one name only.

## `**` must be a whole name

`**` crosses folders only when it fills a whole name: it has a `/` or the start of the pattern (after any leading `!`) before it, and a `/` or the end of the pattern after it. Joined to other text, it is two `*` in a row, which mean the same as one `*`.

| Pattern     | Path         | Match? |
| ----------- | ------------ | :----: |
| `src/**.ts` | `src/a.ts`   |   ✓    |
| `src/**.ts` | `src/a/b.ts` |   ✗    |
| `**.js`     | `a.js`       |   ✓    |
| `**.js`     | `lib/a.js`   |   ✗    |
| `a**b`      | `axb`        |   ✓    |
| `a**b`      | `a/b`        |   ✗    |

::: warning `**.js` is not every `.js` file
For the `.js` files at any depth, write `**/*.js`.
:::

## `dir/**` does not match `dir`

`dist/**` means `dist/` and then anything. The `dist/` part is required, so the path `dist` alone does not match.

| Pattern          | Path                   | Match? |
| ---------------- | ---------------------- | :----: |
| `dist/**`        | `dist`                 |   ✗    |
| `dist/**`        | `dist/app.js`          |   ✓    |
| `dist/**`        | `dist/assets/logo.svg` |   ✓    |
| `{dist,dist/**}` | `dist`                 |   ✓    |
| `{dist,dist/**}` | `dist/assets/logo.svg` |   ✓    |

To match a folder and everything in it, list both: `{dist,dist/**}`. In a walker this rarely matters: both walkers return files only, and both treat an excluded folder as excluding everything inside it.

## A leading `**/` also matches absolute paths

A pattern that starts with `**/` matches the rest at any depth, and it also accepts absolute paths, network paths and Windows drive paths. So `**/*.rs` really means every `.rs` file.

| Pattern              | Path                          | Match? |
| -------------------- | ----------------------------- | :----: |
| `**/node_modules`    | `node_modules`                |   ✓    |
| `**/node_modules`    | `packages/web/node_modules`   |   ✓    |
| `**/node_modules`    | `/home/me/app/node_modules`   |   ✓    |
| `**/node_modules`    | `//server/share/node_modules` |   ✓    |
| `**/node_modules`    | `C:/proj/node_modules`        |   ✓    |
| `**/node_modules`    | `node_modules/react`          |   ✗    |
| `**/node_modules/**` | `node_modules/react/index.js` |   ✓    |

The `node_modules/react` row fails because the whole path must match. Add `/**` to match what is inside.

In the matcher, start the pattern with `/` to match only paths that start with `/`. The walkers refuse such a pattern, and a Windows drive path such as `C:/src/main.rs` does not start with `/`.

| Pattern    | Path           | Match? |
| ---------- | -------------- | :----: |
| `/**/*.rs` | `src/main.rs`  |   ✗    |
| `/**/*.rs` | `/src/main.rs` |   ✓    |
| `**/*.rs`  | `/src/main.rs` |   ✓    |

## Edge cases

### Several `/` in a row

Each `/` in a pattern matches exactly one `/` in the path, except a `/` next to a `**`, which also takes a run of them.

| Pattern           | Path            | Match? |
| ----------------- | --------------- | :----: |
| `src/**/index.ts` | `src//index.ts` |   ✓    |
| `src/index.ts`    | `src//index.ts` |   ✗    |

### `**/**` is one `**`

| Pattern      | Path      | Match? |
| ------------ | --------- | :----: |
| `**/**/*.ts` | `a.ts`    |   ✓    |
| `a/**/**/b`  | `a/b`     |   ✓    |
| `a/**/**/b`  | `a/x/y/b` |   ✓    |

### Names that start with `.`

With `dot: false` (the walkers' default), `**` does not go into a folder whose name starts with `.`, and the wildcards after it do not match such a name either. Write the dot yourself to reach it: `.github/**`.

| Pattern  | Path       | `dot: true` | `dot: false` |
| -------- | ---------- | :---------: | :----------: |
| `**`     | `.env`     |      ✓      |      ✗       |
| `src/**` | `src/.env` |      ✓      |      ✗       |
| `**/*`   | `a/.b`     |      ✓      |      ✗       |
| `**/*`   | `a/b`      |      ✓      |      ✓       |

### `**` next to a brace

To see whether a `**` beside a brace is a whole name, write out each choice of the brace as its own pattern. The same `**` can cross folders in one choice and be a `*` in another.

| Pattern          | Choices                | `**` crosses folders in |
| ---------------- | ---------------------- | ----------------------- |
| `{**,dist}/*.js` | `**/*.js`, `dist/*.js` | the first               |
| `src{**,x}.ts`   | `src**.ts`, `srcx.ts`  | neither                 |
| `**{/a,b}`       | `**/a`, `**b`          | the first               |
| `{a/,b}**`       | `a/**`, `b**`          | the first               |

| Pattern          | Path        | Match? |
| ---------------- | ----------- | :----: |
| `{**,dist}/*.js` | `a/b/c.js`  |   ✓    |
| `src{**,x}.ts`   | `srcfoo.ts` |   ✓    |
| `src{**,x}.ts`   | `src/a.ts`  |   ✗    |
| `**{/a,b}`       | `x/y/a`     |   ✓    |
| `**{/a,b}`       | `x/b`       |   ✗    |
| `{a/,b}**`       | `a/x/y`     |   ✓    |
| `{a/,b}**`       | `b/x`       |   ✗    |

When a pattern starts with a brace, each choice decides on its own whether it accepts absolute paths:

| Pattern                       | Path                 | Match? |
| ----------------------------- | -------------------- | :----: |
| `{**/package.json,README.md}` | `/repo/package.json` |   ✓    |
| `{**/package.json,README.md}` | `/README.md`         |   ✗    |

### `**` inside a brace with no comma

A brace with no comma is plain text, so in `{**}` the `**` sits between `{` and `}` and is a `*`.

| Pattern    | Path        | Match? |
| ---------- | ----------- | :----: |
| `{**}`     | `{a}`       |   ✓    |
| `{**}`     | `{a/b}`     |   ✗    |
| `{a/**/b}` | `{a/x/y/b}` |   ✓    |

---

The full rules are in [GLOB_SPEC](https://github.com/shulaoda/globstar/blob/main/references/spec/GLOB_SPEC.md) §9, with §10.4 and §10.5 for braces and §12 for names that start with `.`.
