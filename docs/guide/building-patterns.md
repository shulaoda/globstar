# Building patterns

Two functions help when a program builds patterns itself. `escape` turns text into a pattern that matches exactly that text. `splitPrefix` (`split_prefix` in Rust) splits a pattern into its plain path and the rest, so that you can move it to another folder.

## Escaping a whole string {#escape}

A folder name can hold characters that mean something in a pattern, such as `[` or `{`. `escape` puts a `\` before each of them, so the result matches the text and nothing else.

::: code-group

```js [JavaScript]
import { escape, globstar } from "@globstar/core";

const root = "/work/my[app]";
escape(root); // "/work/my\\[app\\]"
const inRoot = globstar(`${escape(root)}/**/*.ts`);
inRoot("/work/my[app]/src/a.ts"); // true
```

```rust [Rust]
use globstar::{Glob, escape};

let root = "/work/my[app]";
assert_eq!(escape(root), r"/work/my\[app\]");
let in_root = Glob::new(&format!("{}/**/*.ts", escape(root)))?;
assert!(in_root.is_match(b"/work/my[app]/src/a.ts"));
```

:::

On Windows, `escape` also turns each `\` into `/`, so a native path such as `C:\work\my[app]` goes in as it is.

## Moving a pattern to another folder {#split}

In a repository, each package may list its files from its own folder. To match them from the root, put the package folder in front of each pattern. Joining the two as text fails when a pattern starts with `..`, because the matcher reads `..` as a plain name. `packages/app/../shared/*.ts` never matches `packages/shared/a.ts`.

`splitPrefix` takes off the plain path at the start of a pattern. Join that part as a path, then add the rest:

::: code-group

```js [JavaScript]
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

```rust [Rust]
use globstar::{GlobError, escape, split_prefix};

fn move_to(dir: &str, pattern: &str) -> Result<String, GlobError> {
    let split = split_prefix(pattern)?;
    let mut names = Vec::new();
    for name in dir.split('/').chain(split.prefix.split('/')) {
        match name {
            "" | "." => {}
            ".." => {
                names.pop();
            }
            _ => names.push(name),
        }
    }
    let bang = if split.negated { "!" } else { "" };
    let slash = if split.prefix.is_empty() || split.prefix.ends_with('/') {
        "/"
    } else {
        ""
    };
    Ok(format!("{bang}{}{slash}{}", escape(&names.join("/")), split.rest))
}

assert_eq!(move_to("packages/app", "../shared/src/**/*.ts")?, "packages/shared/src/**/*.ts");
assert_eq!(move_to("packages/app", "!src/**/*.test.ts")?, "!packages/app/src/**/*.test.ts");
assert_eq!(move_to("packages/app", "src/index.ts")?, "packages/app/src/index.ts");
```

:::

- The plain path ends before the first part with a wildcard, a class or a brace, so `prefix` is empty for `**/*.ts` and `{src,lib}/*.ts`.
- A leading `!` comes back as `negated`, so a pattern that leaves files out still leaves them out after the move.
- The walkers resolve `..` in a pattern themselves, as in `src/../lib/*.ts`. The matcher does not.
