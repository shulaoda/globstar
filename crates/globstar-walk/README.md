# globstar-walk

A file system walker built on [`globstar`]. It returns the files that
match the patterns and that no ignore entry matches, the same files as
the npm package [`@globstar/walk`].

```rust
use globstar_walk::Walk;

for entry in Walk::new("src/**/*.rs", ".")? {
    println!("{}", entry?.path().display());
}
```

- It starts in the folder a pattern names, so `src/**/*.rs` reads only
  `src`.
- It skips a folder without reading it when no file below it can match,
  or when every file below it is ignored, as with `dist/**`.
- A pattern that starts with `!` is an ignore entry.
- A pattern that ends in `/` stands for every file below that folder:
  `dist/` is `dist/**`.
- It follows symbolic links, and stops where a link leads back into a
  folder it is already in.

The spec and the test corpus shared by both packages are in the
[repository](https://github.com/shulaoda/globstar).

[`globstar`]: https://crates.io/crates/globstar
[`@globstar/walk`]: https://www.npmjs.com/package/@globstar/walk
