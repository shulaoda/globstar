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
- The paths are relative to the folder you walk, with `/` on every platform: the text the patterns matched.
- The order is not fixed. Sort the list if you need one.

## JavaScript and Rust

|                 | `@globstar/walk`           | `globstar-walk`                   |
| --------------- | -------------------------- | --------------------------------- |
| Returns         | relative paths, files only | `DirEntry` items, files only      |
| Absolute paths  | `absolute: true`           | `entry.path()`                    |
| A read error    | stops the walk             | is one item, and the walk goes on |
| The folder      | `cwd`                      | `cwd`, or the second argument     |
| Blocking or not | `globSync` or `glob`       | an iterator                       |

The other options, `dot`, `caseInsensitive` (`case_insensitive`), `followSymlinks` (`follow_symlinks`) and `ignore`, are the same in both.

## Choose the folder

The walk starts in the current folder. Pass `cwd` (in Rust, the second argument of `Walk::new`) to walk another one.

Patterns are relative to that folder, and they cannot leave it. These are `InvalidPattern` errors:

- A pattern that starts with `/`, like `/src/*.ts`. Write `src/*.ts` instead.
- A pattern that goes above the folder with `..`, like `../shared/*.ts`.
- A `..` after a name that holds a special character, like `*/../a.ts` or `{a/b,c/../d}`. These are `*`, `?`, `[`, `]`, `{`, `}`, `,` and `\`.

A `..` after any other name is allowed, so `src/../*.ts` is read as `*.ts`. `./src/*.ts`, `src//*.ts` and `src/./*.ts` all mean `src/*.ts`.

To walk `/etc` or the folder above, pass it as `cwd`. A `cwd` that does not exist, or that is a file, is an error.

## Leave files out

Start a pattern with `!` to leave out the files it matches. The `ignore` option does the same thing.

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

| Patterns                          | Returns                                                                     |
| --------------------------------- | --------------------------------------------------------------------------- |
| `src/**/*.ts`                     | `src/index.ts` `src/index.test.ts` `src/generated/api.ts` `src/lib/util.ts` |
| `src/**/*.ts` `!**/*.test.ts`     | `src/index.ts` `src/generated/api.ts` `src/lib/util.ts`                     |
| `src/**/*.ts` `!src/generated/**` | `src/index.ts` `src/index.test.ts` `src/lib/util.ts`                        |
| `**/*.js` `!dist/**`              | `node_modules/a/index.js`                                                   |
| `**/*.js` `!**/node_modules/**`   | `dist/index.js`                                                             |
| `**/*.js` `!dist`                 | `dist/index.js` `node_modules/a/index.js`                                   |

Four rules:

- **A `!` pattern is tried on files.** It leaves out the files whose paths it matches, never a folder by its name. `!dist` leaves out a file named `dist`, so `dist/index.js` stays, and `!**/test*` leaves out `test.js` but not `tests/a.js`.
- **To leave out a folder, match everything in it.** Write `!dist/**`, or `!dist/` for short. The walk then skips the folder without reading it. `!dist/*` leaves out only the files right in `dist`, not those in the folders below.
- **Leaving out always wins.** The order of the patterns does not matter, and no pattern brings a file back: `dist/index.js` with `!dist/**` returns nothing.
- **A `!` pattern starts at `cwd`.** `!dist/**` leaves out only the `dist` at the top. To leave out every `dist`, write `!**/dist/**`.

## Hidden files

Like a shell, the walkers skip names that start with `.` unless you ask for them: `*`, `?` and `**` do not match such a name, so `**/*` skips `.env` and does not go into `.git`. Write the dot yourself, or pass `dot: true`.

| Patterns  | Options     | Returns               |
| --------- | ----------- | --------------------- |
| `*`       |             | `package.json`        |
| `*`       | `dot: true` | `.env` `package.json` |
| `.*`      |             | `.env`                |
| `**/.env` |             | `.env`                |

`dot` applies only to the patterns that pick files. In a `!` pattern or an `ignore` entry, wildcards match names that start with `.` either way, so `.github/*.yml` with `!**/*.yml` returns nothing.

## How a walk skips work

- **It starts where the pattern starts.** `src/**/*.ts` reads only `src` and the folders inside it. `{src,test}/**` starts in both folders.
- **It skips a folder when nothing inside can match.** `src/*.ts` reads `src` but not `src/lib`, because `*` cannot cross a `/`.
- **It skips a folder you leave out whole.** With `!**/node_modules/**`, it reads no `node_modules`.

A pattern that starts with `**` or a wildcard starts at the top. `**/*.ts` reads every folder except the ones you leave out and, by default, the hidden ones. The "Skipping folders" example in the [playground](/playground#skipping-folders) shows which folders such a walk skips.

## Folders, links and special files

**Folders.** Both walkers return files only, never a folder, so `src` on its own finds nothing. A pattern that ends in `/` stands for every file in the folder: `src/` is the same as `src/**`.

**Links.** Symbolic links are followed by default:

- A link to a file is returned like the file. A link to a folder is read like the folder.
- A link that points to nothing is skipped, whether its target is gone or the links go round in a circle. So is a link the system will not follow because the path already runs through too many links (32 on macOS, 40 on Linux).
- A link back to a folder above it is followed once and not again, so a loop ends. The files above it come back once more under the link: with a link `loop` to the folder it is in, `**/f` returns `f` and `loop/f`. A folder that several links lead to is read once for each link, so many such links can make a walk slow.
- A link whose target cannot be checked, such as one into a folder you may not open, is an `Io` error if it could be returned or lead to a match.

Patterns, `!` patterns included, match the path the walk took. That path holds the link's own name, never the place the link points to. If `d2` is a link to a folder named `dist` that holds `a.js`, the walk returns `d2/a.js`, and `!**/dist/**` does not leave it out.

**Not following links.** With `followSymlinks: false` (in Rust, `follow_symlinks: false`), a link that matches is returned as itself, whether it points to a file, a folder or nothing: `*` returns the link `dist`, and so does `dist`. It is matched as a file, so `!dist/**` does not leave it out, but `!dist` does.

The walk goes into a link only when a pattern goes on below it:

- `dist/**` reads the folder that `dist` points to.
- `node_modules/foo/dist/**` goes through the link `node_modules/foo`, as in a pnpm project.

Use `false` on folders you do not control, such as a cloned repository or an unpacked archive. Only the links your patterns go on below are entered, and those can still lead out of the folder.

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

- **`InvalidPattern`** means a pattern cannot be used, such as `src/[a` or `/src/*.ts`. It comes before any folder is read, and `reason` says what is wrong.
- **`Io`** means something on the disk could not be read, such as a missing `cwd`, a folder you may not open, or a link whose target cannot be checked. `path` names it.

A folder deleted during the walk is not an error. The walk leaves it out.

## Edge cases

### A `!` goes first

A `!` counts only at the very start of a pattern:

- `!x` leaves `x` out.
- `!!x` is the same as `x`.
- `\!x` and `./!x` match the name `!x`.

An `ignore` entry cannot start with `!`. `ignore: ["!x"]` would leave out everything except `x`, which is never what an ignore list means, so it is an error.

### Upper and lower case

With `caseInsensitive: true`, the walk starts in the top folder and compares every name it reads in any case, so it finds the same files on every disk. `SRC/*.ts` finds `src/a.ts`, and the paths you get back are spelled as on disk. Since the walk reads each folder on the way, a folder you may enter but not list is an `Io` error with this option.

Without it, the fixed start of a pattern, such as `src` in `src/**/*.ts`, is opened as written. On a disk that respects case, as on Linux, `SRC/*.ts` finds nothing when the folder is `src`. Disks on macOS and Windows ignore case by default, so there `SRC/*.ts` opens the folder `src`, and the paths you get back start with `SRC`. This works only for names written in ASCII: `CAFÉ/*.ts` does not find a folder named `café`.

On these disks, a pattern can also get past an exclude spelled in another case. `.GIT/config` reaches the file `.git/config`, though `!**/.git/**` leaves out what is in `.git`. If your excludes must hold against patterns written by others, walk with `caseInsensitive: true`.
