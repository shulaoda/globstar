import { copyFile, mkdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { defineConfig, type Plugin } from "vitepress";

const SPEC = "https://github.com/shulaoda/globstar/blob/main/references/spec/GLOB_SPEC.md";

export default defineConfig({
  title: "globstar",
  description:
    "One glob dialect, implemented twice: a Rust crate and a JavaScript package that match byte for byte.",
  lang: "en-US",
  cleanUrls: true,
  lastUpdated: true,

  themeConfig: {
    nav: [
      { text: "Guide", link: "/guide/introduction", activeMatch: "/guide/" },
      { text: "API", link: "/api/javascript", activeMatch: "/api/" },
      { text: "Playground", link: "/playground" },
      { text: "Spec", link: SPEC },
    ],

    // One sidebar for the guide and the API pages, so the reference
    // stays one click away from every page.
    sidebar: [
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
          { text: "The ** wildcard", link: "/guide/globstar" },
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
          { text: "Directory matching", link: "/guide/directory-matching" },
          { text: "Errors and limits", link: "/guide/errors" },
        ],
      },
      {
        text: "Reference",
        items: [
          { text: "JavaScript API", link: "/api/javascript" },
          { text: "Rust API", link: "/api/rust" },
          { text: "Compared with other tools", link: "/guide/compared" },
        ],
      },
    ],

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

  // The playground imports `@globstar/core` from the workspace, so it
  // always runs the checked-out matcher.
  vite: { plugins: [leanChunks()] },
});

// VitePress makes each page's lean chunk (the page without its static
// HTML, which the server-rendered page already holds) by adding it to
// the bundle in `generateBundle`. Rolldown, under vite-plus, ignores that
// assignment, so every page asked for a `.lean.js` file that was never
// written. This emits them the way VitePress builds them, before its own
// hook removes the markers. Drop it once VitePress emits them itself.
function leanChunks(): Plugin {
  const staticStrip = /['"`]__VP_STATIC_START__[^]*?__VP_STATIC_END__['"`]/g;
  return {
    name: "globstar:lean-chunks",
    enforce: "pre",
    apply: "build",
    generateBundle(_options, bundle) {
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== "chunk" || !chunk.isEntry || !chunk.facadeModuleId?.endsWith(".md")) {
          continue;
        }
        const fileName = chunk.fileName.replace(/\.js$/, ".lean.js");
        if (fileName in bundle) continue;
        this.emitFile({ type: "asset", fileName, source: chunk.code.replace(staticStrip, '""') });
      }
    },
  };
}
