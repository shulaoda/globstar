# @globstar/walk

Filesystem walker powered by [`@globstar/core`]. Static-prefix
jump-start, `matchDir` subtree pruning, symlink cycle breaking,
`!`-pattern auto-split into the ignore set. It yields the files that
match and that no ignore entry matches, as the Rust twin does. A pattern
that ends in `/` stands for every file below that folder, and a folder
whose files are all left out, as with `dist/**`, is skipped unread.

```js
import { glob } from "@globstar/walk";

const files = await glob(["src/**", "!src/generated/**"]);
```

The Rust twin is the [`globstar-walk`] crate. Specs and the shared
corpus live in the [repository](https://github.com/shulaoda/globstar).

[`@globstar/core`]: https://www.npmjs.com/package/@globstar/core
[`globstar-walk`]: https://crates.io/crates/globstar-walk
