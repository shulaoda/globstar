---
layout: home

hero:
  name: globstar
  text: Glob patterns for Rust and JavaScript
  tagline: Find files and match paths with one set of rules.
  actions:
    - theme: brand
      text: Get started
      link: /guide/getting-started
    - theme: alt
      text: Try it in the playground
      link: /playground

features:
  - title: Fast and light
    details: In nearly every benchmark it builds faster and uses less memory than other glob libraries. Matching takes nanoseconds and never backtracks, so no pattern can make it hang.
    link: https://github.com/shulaoda/globstar/blob/main/BENCHMARKS.md
    linkText: Benchmarks
  - title: Clear rules
    details: <code>*</code> stays inside one folder and <code>**</code> crosses folders. Every rule is written down, and a broken pattern, such as an unclosed <code>[</code>, is an error that points at the problem.
    link: /guide/syntax
    linkText: Pattern basics
  - title: Rust and JavaScript
    details: The crate and the npm package run one algorithm and agree on every path, so a tool that uses both gets the same files from each. Neither has third-party dependencies.
    link: https://github.com/shulaoda/globstar/blob/main/references/spec/GLOB_SPEC.md
    linkText: Specification
  - title: Reads only what it needs
    details: The walker starts at the fixed part of a pattern and skips folders that cannot hold a match. <code>src/*/test/*.ts</code> reads only <code>src</code>, the folders in it and their <code>test</code> folders.
    link: /guide/walking
    linkText: Finding files
---
