# globstar-walk

Filesystem walker powered by [`globstar`]. Static-prefix jump-start,
`match_dir` subtree pruning, symlink cycle breaking, `!`-pattern
auto-split into the ignore set. It yields the files that match and that
no ignore entry matches, as the JS twin does. A pattern that ends in `/`
stands for every file below that folder, and a folder whose files are all
left out, as with `dist/**`, is skipped unread.

```rust
use globstar_walk::Walk;

for entry in Walk::new("src/**/*.rs", ".")? {
    println!("{}", entry?.path().display());
}
```

The JS twin is [`@globstar/walk`]. Specs and the shared corpus live in
the [repository](https://github.com/shulaoda/globstar).

[`globstar`]: https://crates.io/crates/globstar
[`@globstar/walk`]: https://www.npmjs.com/package/@globstar/walk
