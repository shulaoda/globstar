::: code-group

```js [JavaScript]
import { glob } from "@globstar/walk";
import { globstar } from "@globstar/core";

// Find files under the current folder
const patterns = ["src/**/*.ts", "!**/*.test.ts"];
const files = await glob(patterns);

// Or test the paths you already have
const isDoc = globstar("docs/**/*.md");
isDoc("docs/guide/intro.md"); // true
```

```rust [Rust]
use globstar::Glob;
use globstar_walk::Walk;

// Find files under the current folder
let patterns = ["src/**/*.rs", "!**/tests/**"];
for entry in Walk::from_patterns(patterns, ".")? {
    println!("{}", entry?.path().display());
}

// Or test the paths you already have
let is_doc = Glob::new("docs/**/*.md")?;
assert!(is_doc.is_match(b"docs/guide/intro.md"));
```

:::
