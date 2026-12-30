# globstar-walk

A file system walker built on [`globstar`]. It returns the files that
match the patterns and that no ignore entry matches, the same files as
the npm package [`@globstar/walk`].

```rust
use globstar_walk::Walk;

let patterns = ["src/**", "!src/generated/**"];
for entry in Walk::from_patterns(patterns, ".").unwrap() {
    println!("{}", entry.unwrap().path().display());
}
```

- It starts in the folder a pattern names, so `src/**` reads only `src`.
- It skips a folder without reading it when no file below it can match,
  or when every file below it is ignored, as with `src/generated/**`.
- A pattern that starts with `!` is an ignore entry.
- A pattern that ends in `/` stands for every file below that folder:
  `dist/` is `dist/**`.
- It follows symbolic links. A link back to a folder above it is followed
  once, so a loop ends.

The spec and the test corpus shared by both packages are in the
[repository](https://github.com/shulaoda/globstar).

[`globstar`]: https://crates.io/crates/globstar
[`@globstar/walk`]: https://www.npmjs.com/package/@globstar/walk
