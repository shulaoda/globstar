# Building patterns

A tool often writes patterns in code: from a folder it found on the disk, or from patterns a user wrote in another folder. Two functions help. `escape` turns any text into a pattern that matches that text, and `splitPrefix` (in Rust, `split_prefix`) cuts off the plain path at the start of a pattern, so that you can move the pattern.

## Escaping a whole string {#escape}

To match a name or a path you did not write, such as a folder from the system, let `escape` add the backslashes. It puts a `\` before `* ? [ ] { } , \` and before a `!` at the start, so the result matches that string and nothing else, even as an item of a brace.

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
let in_root = Glob::new(&format!("{}/**/*.rs", escape(root)))?;
assert!(in_root.is_match(b"/work/my[app]/src/main.rs"));
```

:::

- On Windows, `\` is a separator in a path, so `escape` writes each one as `/`, and a native path goes in as it is: `escape("C:\\work\\my[app]")` gives `"C:/work/my\\[app\\]"`.
- An empty string gives an empty pattern, which does not compile.
- With `caseInsensitive: true`, the result also matches the string in other cases, as any pattern does.

## Moving a pattern to another folder {#split}

A tool may read patterns written from one folder and match them from another, as when each package of a repository lists its files from its own folder. Joining the two as text breaks when the pattern climbs with `..`, because the matcher reads `..` as a plain name: `packages/app/../shared/*.ts` never matches `packages/shared/a.ts`.

`splitPrefix` cuts off the plain path in front, so that you can join it as a path, and gives back the rest of the pattern to put after it:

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
    let slash = if split.rest.is_empty() { "" } else { "/" };
    Ok(format!("{bang}{}{slash}{}", escape(&names.join("/")), split.rest))
}

assert_eq!(move_to("packages/app", "../shared/src/**/*.rs")?, "packages/shared/src/**/*.rs");
assert_eq!(move_to("packages/app", "!src/**/*.test.rs")?, "!packages/app/src/**/*.test.rs");
assert_eq!(move_to("packages/app", "src/main.rs")?, "packages/app/src/main.rs");
```

:::

- The cut is at the first part with a wildcard, a class or a brace, so `prefix` is empty for `**/*.ts` and for `{src,lib}/*.ts`. Braces are not expanded.
- A non-empty `prefix` with a `rest` after it ends in `/`, so the parts join back without a `/` added. `path.posix.normalize` keeps that `/`, and `path.posix.join` drops it when `prefix` is empty.
- A `!` at the start comes back as `negated`, so a pattern that leaves files out still leaves them out once moved.
- The walkers read `..` by text, so `src/../lib/*.ts` already works there. The matcher does not, and a tool that also matches paths needs the move.

---

The full rules are in [GLOB_SPEC](https://github.com/shulaoda/globstar/blob/main/references/spec/GLOB_SPEC.md) §18 (`escape`) and §19 (`split_prefix`).
