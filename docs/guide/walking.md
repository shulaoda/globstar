# Finding files

`glob` from `@globstar/walk` and `Walk` from `globstar-walk` look through a folder and return the files your patterns match. They follow the same rules as the matcher, and they skip every folder that cannot hold a match.

The examples on this page walk this folder:

```
app
├── .env
├── package.json
├── dist
│   └── index.js
├── node_modules
│   └── a
│       └── index.js
└── src
    ├── index.ts
    ├── index.test.ts
    ├── generated
    │   └── api.ts
    └── lib
        └── util.ts
```

## A first walk

::: code-group

```js [JavaScript]
import { glob, globSync } from "@globstar/walk";

const files = await glob("src/**/*.ts", { cwd: "app" });
// [
//   "src/index.ts",
//   "src/index.test.ts",
//   "src/generated/api.ts",
//   "src/lib/util.ts",
// ]

const same = globSync("src/**/*.ts", { cwd: "app" });
```

```rust [Rust]
use globstar_walk::Walk;

for entry in Walk::new("src/**/*.ts", "app")? {
    println!("{}", entry?.relative());
}
// src/index.ts
// src/index.test.ts
// src/generated/api.ts
// src/lib/util.ts
```

:::

- `glob` returns a promise and reads several folders at once. `globSync` reads one folder at a time and returns the list. Both find the same files.
- The paths are relative to the folder you walk, with `/` on every platform: the text the patterns matched. For absolute paths, pass `absolute: true` in JavaScript, or use `entry.path()` in Rust.
- The order is not fixed. Sort the list if you need one.

## Choose the folder

The walk starts in the current folder. Pass `cwd` (in Rust, the second argument of `Walk::new`) to walk another one.

Patterns are relative to that folder, and they cannot leave it. A pattern that starts with `/`, like `/src/*.ts`, is an `InvalidPattern` error: write `src/*.ts`. So is one that goes above that folder with `..`, like `../shared/*.ts`, and one with a `..` after a wildcard, like `*/../a.ts`. `src/../*.ts` is read as `*.ts`. To walk `/etc` or the folder above, pass it as `cwd`.

A `cwd` that does not exist, or that is a file, is an error. You never get an empty list because of a typo in it.

## Leave files out

Start a pattern with `!` to leave out what it matches. The `ignore` option does the same thing. The walk then goes on as if what you left out were not there.

::: code-group

```js [JavaScript]
import { glob } from "@globstar/walk";

await glob(["src/**/*.ts", "!**/*.test.ts"], { cwd: "app" });

// the same
await glob("src/**/*.ts", { cwd: "app", ignore: ["**/*.test.ts"] });
```

```rust [Rust]
use globstar_walk::{Walk, WalkOptions};

let walk = Walk::from_patterns(["src/**/*.ts", "!**/*.test.ts"], "app")?;

// the same
let opts = WalkOptions {
    ignore: vec!["**/*.test.ts".into()],
    ..WalkOptions::new("app")
};
let walk = Walk::new("src/**/*.ts", opts)?;
```

:::

| Patterns                       | Returns                                                                     |
| ------------------------------ | --------------------------------------------------------------------------- |
| `src/**/*.ts`                  | `src/index.ts` `src/index.test.ts` `src/generated/api.ts` `src/lib/util.ts` |
| `src/**/*.ts` `!**/*.test.ts`  | `src/index.ts` `src/generated/api.ts` `src/lib/util.ts`                     |
| `src/**/*.ts` `!src/generated` | `src/index.ts` `src/index.test.ts` `src/lib/util.ts`                        |
| `**/*.js` `!dist`              | `node_modules/a/index.js`                                                   |
| `**/*.js` `!**/node_modules`   | `dist/index.js`                                                             |

Four rules:

- **A folder you leave out takes everything inside it with it**, and the walker never reads it. `!dist` leaves out `dist/index.js`, though the pattern `dist` does not match that file. `!dist/`, `!dist/*` and `!dist/**` leave out the folder `dist` the same way, since `*` and `**` can also match nothing.
- **Leaving out always wins.** The order of the list does not matter, and no pattern brings back a file that a `!` pattern left out, not even one that writes the file out: `dist/index.js` with `!dist` returns nothing. This is unlike `.gitignore`, where a later `!` rule can.
- **A `!` pattern that ends in `/` matches folders only.** `!**/build/` leaves out every folder named `build`, but not a file named `build`.
- **A `!` pattern starts at `cwd`, like every pattern.** `!dist` leaves out the `dist` at the top only, and `!**/dist` every one. In a `.gitignore`, a line without a `/` works at any depth.

## Hidden files

Like a shell, the walkers skip names that start with `.` unless you ask for them: `*`, `?` and `**` do not match such a name, so `**/*` skips `.env` and does not go into `.git`. Write the dot yourself, or pass `dot: true`.

| Patterns  | Options     | Returns               |
| --------- | ----------- | --------------------- |
| `*`       |             | `package.json`        |
| `*`       | `dot: true` | `.env` `package.json` |
| `.*`      |             | `.env`                |
| `**/.env` |             | `.env`                |

The tables list the files both walkers return.

## How a walk skips work

- **It starts where the pattern starts.** `src/**/*.ts` reads `src` and the folders inside it, and nothing else. `{src,test}/**` starts in both folders.
- **It skips a folder when nothing inside can match.** `src/*.ts` reads `src`, but not `src/lib`: `*` cannot cross a `/`.
- **It skips the folders you leave out**, without reading them.

A pattern that starts with `**` or a wildcard reads from the top. `**/*.ts` reads every folder except the ones you leave out and, by default, the hidden ones. The [playground](/playground)'s "Skipping folders" example shows which folders a walk from the top skips.

## Folders, links and special files

**Folders.** Both walkers return files only, never a folder. A pattern that ends in `/` matches folders only, so on its own it returns nothing: `src/*/` finds no file. In a `!` pattern or in `ignore`, it leaves those folders out.

**Links.** Symbolic links are followed: a link to a file is returned like the file, and a link to a folder is read like the folder. A link that points to nothing, because its target is gone or the links go round in a circle, is skipped. A link whose target cannot be checked, such as one into a folder you may not open, is an `Io` error when it could be returned or lead to a match. A link that leads back to a folder above it is not followed again, so a loop ends. A folder that several links lead to is read once for each link, though, so a tree with many such links can take very long.

With `followSymlinks: false` (in Rust, `follow_symlinks: false`), a link is returned as itself when it matches, even one that points to nothing, and the walk does not go into it: `*` returns the link `dist`. A link on a path that a pattern writes out is still followed: `dist/**` reads the folder that `dist` points to, and `node_modules/foo/dist/**` goes through the link `node_modules/foo`, as in a pnpm project. So the pattern `dist` names that folder, and a folder is never returned. Use `false` on folders you do not control, such as a cloned repository or an unpacked archive: only the links your patterns name are followed, and those can still lead out of the folder.

Every pattern, the ones that leave out included, matches the path the walk took, with the link's own name in it, and never the place the link points to. `!**/dist` leaves out a link named `dist` wherever it points, and `out/dist/a.js` below a link `out`, but not `d2/a.js` below a link `d2` to a folder named `dist`.

**Special files.** Pipes, sockets and devices are never returned.

## Errors

::: code-group

```js [JavaScript]
import { glob, WalkError } from "@globstar/walk";

try {
  await glob("src/[a", { cwd: "app" });
} catch (err) {
  if (!(err instanceof WalkError)) throw err;
  err.kind; // "InvalidPattern"
  err.pattern; // "src/[a"
}
```

```rust [Rust]
use globstar_walk::{Walk, WalkError};

match Walk::new("src/[a", "app") {
    Ok(walk) => println!("{} files", walk.count()),
    Err(WalkError::InvalidPattern { pattern, reason, .. }) => eprintln!("{pattern}: {reason}"),
    Err(err) => eprintln!("{err}"),
}
```

:::

There are two kinds:

- **`InvalidPattern`**: a pattern does not compile, or the walker refuses it, as one that starts with `/` ([Walker errors](./errors.md#walker-errors) lists them). `pattern` is the pattern as you wrote it, and `reason` says what is wrong. It comes before any folder is read.
- **`Io`**: something on the disk could not be read, for example a missing `cwd`, a folder you have no permission to read, or a link whose target cannot be checked. `path` names it.

The walkers never hide a read error. In JavaScript, the walk stops: `globSync` throws and `glob` rejects, and you get no partial list. In Rust, each read error is one item of the iterator and the walk goes on, so you can log it and continue, or stop with `?`. A folder deleted during the walk is not an error; it is just left out.

## JavaScript and Rust

|                 | `@globstar/walk`           | `globstar-walk`               |
| --------------- | -------------------------- | ----------------------------- |
| Returns         | relative paths, files only | `DirEntry` items, files only  |
| Absolute paths  | `absolute: true`           | `entry.path()`                |
| A read error    | stops the walk             | is one item; the walk goes on |
| The folder      | `cwd`                      | `cwd`, or the second argument |
| Blocking or not | `globSync` or `glob`       | an iterator                   |

The other options, `dot`, `caseInsensitive` (`case_insensitive`), `followSymlinks` (`follow_symlinks`) and `ignore`, are the same in both.

## Edge cases

### `!` patterns are tried on folders too

A `!` pattern leaves out any folder it matches, with everything inside. `!**/*.log` also leaves out a folder named `old.log`. End the pattern in `/` to match folders only, or name the files more exactly.

### A `!` goes first

In the pattern list, a `!` counts only at the very start: `!x` leaves `x` out, `!!x` is the same as `x`, and in `./!x` the `!` is part of the name. `ignore: ["!x"]` is an error: it would leave out everything except `x`, which is never what an ignore list means. For a name that starts with `!`, write `\!`.

### Upper and lower case on macOS and Windows

The fixed start of a pattern, such as `src` in `src/**/*.ts`, is opened as written. Disks on macOS and Windows ignore case by default, so `SRC/*.ts` opens the folder `src` there, and the paths you get back say `SRC`. This works for the ASCII letters only: `CAFÉ/*.ts` does not find a folder named `café`. That also lets a pattern get past an exclude spelled in another case: `.GIT/config` reaches `.git/config` past `!**/.git/**`. If your exclude list must hold against patterns written by others, walk with `caseInsensitive: true`.

On a disk that respects case (Linux), `caseInsensitive: true` does not help the start of a pattern find a folder: `SRC/*.ts` finds nothing when the folder is `src`. Write the start in the folder's case, or as a class: `[Ss][Rr][Cc]/*.ts`.

---

The full rules are in [WALKER_SPEC](https://github.com/shulaoda/globstar/blob/main/references/spec/WALKER_SPEC.md).
