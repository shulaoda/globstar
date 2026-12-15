# @globstar/walk

The walker, for Node. It finds files on disk with the matcher from [`@globstar/core`](./core.md), its only dependency. It includes its types and needs Node 22 or newer.

```js
import { glob, globSync, WalkError } from "@globstar/walk";
```

The options type is exported as `GlobOptions`.

## `glob(patterns, options?)` and `globSync(patterns, options?)`

Find the files under a folder that the patterns match.

```ts
function glob(patterns: string | Iterable<string>, options?: GlobOptions): Promise<string[]>;
function globSync(patterns: string | Iterable<string>, options?: GlobOptions): string[];
```

```js
const files = await glob(["src/**/*.ts", "!**/*.test.ts"], { cwd: "app" });
```

- The result holds files only, as paths relative to `cwd` with `/` (`src/a.ts`), in no fixed order. `absolute: true` returns absolute paths.
- A pattern that starts with `!` leaves files out. A folder it matches is left out with everything inside it.
- `glob` reads several folders at once. `globSync` reads one at a time and blocks.
- An error rejects the promise (`glob`) or throws (`globSync`), and there is no partial result.

[Finding files](../../guide/walking.md) explains all of this with examples.

## Options

| Option            | Type                 | Default | What it does                                                                                                               |
| ----------------- | -------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------- |
| `cwd`             | `string`             | `"."`   | The folder to walk. Patterns are relative to it.                                                                           |
| `dot`             | `boolean`            | `false` | Lets wildcards match names that start with `.`.                                                                            |
| `caseInsensitive` | `boolean`            | `false` | Makes the ASCII letters match in either case.                                                                              |
| `followSymlinks`  | `boolean`            | `true`  | Follows symbolic links. `false` returns links as they are, unless a pattern names one.                                     |
| `absolute`        | `boolean`            | `false` | Returns absolute paths instead of paths relative to `cwd`.                                                                 |
| `ignore`          | `string \| string[]` | `[]`    | More patterns to leave out, the same as `!` patterns. A folder goes with everything in it. An entry cannot start with `!`. |

Options are checked as in [the matcher](./core.md#options): an unknown option or a value of the wrong type is a `TypeError`.

## `WalkError`

Thrown by `globSync`, and the reason `glob` rejects.

| Field     | Set for            | What it holds                                                                                                                                           |
| --------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`    | every error        | `"WalkError"`                                                                                                                                           |
| `kind`    | every error        | `"InvalidPattern"` or `"Io"`                                                                                                                            |
| `pattern` | `"InvalidPattern"` | the pattern as you wrote it (one over the size limit is cut to its first 64 characters and `…`)                                                         |
| `reason`  | `"InvalidPattern"` | what is wrong with it                                                                                                                                   |
| `path`    | `"Io"`             | the folder being read, or the path that failed                                                                                                          |
| `cause`   | both kinds         | the [`GlobError`](./core.md#globerror) behind an `"InvalidPattern"` (none when the walker refuses the pattern itself), or Node's error behind an `"Io"` |

```js
try {
  await glob("src/**", { cwd: "missing" });
} catch (err) {
  if (!(err instanceof WalkError)) throw err;
  err.kind; // "Io"
}
```

When the walker changed a pattern before reading it, such as `./src/[a`, `reason` ends with `(read as 'src/[a')`, and the `at` of the `GlobError` in `cause` counts in that text.

`JSON.stringify(err)` keeps the name, the kind, the message and the fields, without `cause`.
