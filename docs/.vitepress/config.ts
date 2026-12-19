import { execFileSync } from "node:child_process";
import { copyFile, mkdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { defineConfig } from "vitepress";

const GUIDE_SIDEBAR = [
  {
    text: "Introduction",
    items: [
      { text: "What is globstar?", link: "/guide/introduction" },
      { text: "Getting started", link: "/guide/getting-started" },
    ],
  },
  {
    text: "Writing patterns",
    items: [
      { text: "Pattern basics", link: "/guide/syntax" },
      { text: "Recursive wildcard", link: "/guide/globstar" },
      { text: "Character classes", link: "/guide/character-classes" },
      { text: "Braces", link: "/guide/braces" },
    ],
  },
  {
    text: "Using globstar",
    items: [
      { text: "Finding files", link: "/guide/walking" },
      { text: "Matching paths", link: "/guide/matching" },
      { text: "Several patterns", link: "/guide/multi-pattern" },
      { text: "Errors and limits", link: "/guide/errors" },
    ],
  },
  {
    text: "For tool authors",
    items: [
      { text: "Building patterns", link: "/guide/building-patterns" },
      { text: "Directory matching", link: "/guide/directory-matching" },
    ],
  },
  { text: "Compared with other tools", link: "/guide/compared" },
];

const API_SIDEBAR = [
  {
    text: "JavaScript",
    items: [
      { text: "@globstar/core", link: "/api/js/core" },
      { text: "@globstar/walk", link: "/api/js/walk" },
    ],
  },
  {
    text: "Rust",
    items: [
      { text: "globstar", link: "/api/rust/globstar" },
      { text: "globstar-walk", link: "/api/rust/globstar-walk" },
    ],
  },
];

const SPEC = "https://github.com/shulaoda/globstar/blob/main/references/spec/GLOB_SPEC.md";

// A page's "Last updated" is the date of its last commit. A shallow clone
// holds one commit, which would date every page, so it is refused.
const shallow = execFileSync("git", ["rev-parse", "--is-shallow-repository"], {
  encoding: "utf8",
}).trim();
if (shallow === "true") {
  throw new Error("the docs build needs the full git history (fetch-depth: 0)");
}

export default defineConfig({
  title: "globstar",
  description:
    "One glob dialect, implemented twice: a Rust crate and a JavaScript package with the same answer for every pattern and path.",
  lang: "en-US",
  cleanUrls: true,
  lastUpdated: true,

  themeConfig: {
    nav: [
      { text: "Guide", link: "/guide/introduction", activeMatch: "/guide/" },
      { text: "API", link: "/api/js/core", activeMatch: "/api/" },
      { text: "Playground", link: "/playground" },
      { text: "Spec", link: SPEC },
    ],

    // Keyed by path: the guide and the API each have their own, and the
    // home page and the playground have none.
    sidebar: { "/guide/": GUIDE_SIDEBAR, "/api/": API_SIDEBAR },

    socialLinks: [{ icon: "github", link: "https://github.com/shulaoda/globstar" }],
    search: { provider: "local" },
    editLink: {
      pattern: "https://github.com/shulaoda/globstar/edit/main/docs/:path",
      text: "Edit this page on GitHub",
    },
    outline: [2, 3],
    footer: { message: "Released under the MIT License." },
  },

  // Table cells get classes: one that holds only ✓ or ✗ is a mark, told
  // apart by color, and one that holds a phrase of prose keeps a width on
  // phones, where the code columns beside it do not wrap.
  markdown: {
    config(md) {
      md.core.ruler.push("table-cells", (state) => {
        state.tokens.forEach((token, i) => {
          const inline = state.tokens[i + 1];
          if (token.type !== "td_open" || inline?.type !== "inline") return;
          const parts = inline.children ?? [];
          const mark =
            parts.length === 1 && parts[0].type === "text" ? parts[0].content.trim() : "";
          if (mark === "✓" || mark === "✗") {
            parts[0].type = "html_inline";
            parts[0].content = `<span class="${mark === "✓" ? "mark-yes" : "mark-no"}">${mark}</span>`;
            return;
          }
          const prose = parts.filter((p) => p.type === "text").map((p) => p.content);
          if (prose.join("").length > 24) token.attrJoin("class", "prose");
        });
      });
    },
  },

  // Void serves `/guide/syntax` from `guide/syntax/index.html` and never
  // from `guide/syntax.html`, which is what `cleanUrls` builds: give every
  // page a nested index too, so the clean links work there as well.
  async buildEnd(site) {
    for (const page of site.pages) {
      const html = page.replace(/\.md$/, ".html");
      if (basename(html) === "index.html") continue;
      const dir = join(site.outDir, html.slice(0, -".html".length));
      await mkdir(dir, { recursive: true });
      await copyFile(join(site.outDir, html), join(dir, "index.html"));
    }
  },
});
