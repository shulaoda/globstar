---
layout: home

hero:
  name: globstar
  text: Glob patterns for Rust and JavaScript
  tagline: Find files and match paths with one set of rules. The Rust crate and the npm package give the same answer for every path.
  actions:
    - theme: brand
      text: Get started
      link: /guide/getting-started
    - theme: alt
      text: Try it in the playground
      link: /playground

features:
  - title: Same answer in both languages
    details: Write a pattern once. The Rust crate and the JavaScript package agree on every path, so a tool that uses both never gets two different lists of files.
  - title: Finds files without reading everything
    details: The walker starts where your pattern starts and skips folders that cannot hold a match. <code>src/**/*.ts</code> begins in <code>src</code> and never reads the rest of the project.
  - title: Rules you can predict
    details: <code>*</code> stays inside one folder, <code>**</code> crosses folders, and every rule is written down. A broken pattern, such as an unclosed <code>[</code>, stops with an error that points at the problem.
  - title: Safe with any pattern
    details: No dependencies and no backtracking. Matching takes at most the path's length times the pattern's, so no pattern can make it hang.
---
