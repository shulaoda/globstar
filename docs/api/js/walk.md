# @globstar/walk

The walker, for Node. It finds files on disk with the matcher from [`@globstar/core`](./core.md), its only dependency. It includes its types and needs Node 22 or newer.

```sh
vp add @globstar/walk
```

```ts
import { glob, globSync, WalkError, type GlobOptions } from "@globstar/walk";
```

## `glob()` and `globSync()`

Find the files under a folder that the patterns match.

```ts
function glob(
  patterns: string | Iterable<string>, // a ! pattern leaves files out
  options?: GlobOptions,
): Promise<string[]>;

function globSync(
  patterns: string | Iterable<string>, // as in glob()
  options?: GlobOptions,
): string[];
```

- The result holds files only, as paths relative to `cwd` with `/` (`src/a.ts`), in no fixed order. `absolute: true` returns absolute paths with the platform's separator, as `path.resolve(cwd, file)` gives them.
- A pattern that starts with `!` leaves out the files it matches. A pattern that ends in `/` stands for every file in that folder, so `!dist/` is `!dist/**`.
- `glob` reads several folders at once. `globSync` reads one at a time and blocks.
- An error rejects the promise (`glob`) or throws (`globSync`) a [`WalkError`](#walkerror), and there is no partial result. Arguments of the wrong type are a `TypeError`.

```js
await glob(["src/**/*.ts", "!**/*.test.ts"], { cwd: "app" });
// ["src/index.ts", "src/generated/api.ts", "src/lib/util.ts"]

globSync("**/*.js", { cwd: "app", ignore: "node_modules/**" });
// ["dist/index.js"]
```

[Finding files](../../guide/walking.md) explains all of this with examples.

## `GlobOptions`

```ts
interface GlobOptions {
  cwd?: string;
  dot?: boolean;
  caseInsensitive?: boolean;
  followSymlinks?: boolean;
  absolute?: boolean;
  ignore?: string | readonly string[];
}
```

| Option            | Default | What it does                                                                                                        |
| ----------------- | ------- | ------------------------------------------------------------------------------------------------------------------- |
| `cwd`             | `"."`   | The folder to walk. Patterns are relative to it.                                                                    |
| `dot`             | `false` | Lets wildcards match names that start with `.`. In patterns that leave files out, they match such names either way. |
| `caseInsensitive` | `false` | Makes letters match in any case.                                                                                    |
| `followSymlinks`  | `true`  | Follows symbolic links. `false` returns links as they are, unless a pattern names one.                              |
| `absolute`        | `false` | Returns absolute paths instead of paths relative to `cwd`.                                                          |
| `ignore`          | `[]`    | More patterns for files to leave out, the same as `!` patterns. An entry cannot start with `!`.                     |

Options are checked as in [the matcher](./core.md#globstaroptions). An option set to `undefined` keeps its default, and an unknown option or a value of the wrong type is a `TypeError`.

## `WalkError`

Thrown by `globSync`, and the reason `glob` rejects. `kind` names the problem, and the other fields are set only for the kind that has them.

```ts
class WalkError extends Error {
  name: "WalkError";
  kind: "InvalidPattern" | "Io";
  pattern?: string; // InvalidPattern: the pattern as you wrote it
  reason?: string; // InvalidPattern: what is wrong with it
  path?: string; // Io: the folder being read, or the path that failed
  cause?: Error; // the error behind it
}
```

- `cause` is the [`GlobError`](./core.md#globerror) behind an `InvalidPattern`, or Node's error behind an `Io`. It is not set when the walker refuses a pattern itself, such as one that starts with `/` or goes above `cwd` with `..`.
- A pattern over the size limit is cut in `pattern` to its first 64 characters and `…`.
- When the walker changed a pattern before reading it, such as `./src/[a`, `reason` ends with `(read as 'src/[a')`, and the `at` of the `GlobError` counts in that text.
- `JSON.stringify(err)` keeps the name, the kind, the message and the fields, without `cause`.

```js
try {
  await glob("src/**", { cwd: "missing" });
} catch (err) {
  if (!(err instanceof WalkError)) throw err;
  err.kind; // "Io"
  err.cause.code; // "ENOENT"
}
```
