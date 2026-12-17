<script setup lang="ts">
import { compileMatcher, GlobError } from "@globstar/core";
import { computed, onMounted, ref, watch } from "vue";
import { splitBangs } from "../../../packages/globstar-walk/src/options.js";

type Mode = "list" | "tree";

interface Example {
  name: string;
  patterns: string[];
  paths: string[];
  dot?: boolean;
  caseInsensitive?: boolean;
  mode?: Mode;
}

const EXAMPLES: Example[] = [
  {
    name: "Source files",
    patterns: ["src/**/*.{ts,tsx}", "**/README.md"],
    paths: [
      "src/index.ts",
      "src/components/App.tsx",
      "src/styles/app.css",
      "lib/util.ts",
      "README.md",
      "docs/README.md",
    ],
  },
  {
    name: "Excluding",
    patterns: ["src/**/*.ts", "!**/*.test.ts", "!src/generated"],
    paths: [
      "src/index.ts",
      "src/index.test.ts",
      "src/lib/util.ts",
      "src/generated/api.ts",
      "lib/util.ts",
    ],
  },
  {
    name: "Skipping folders",
    patterns: ["src/**/*.ts", "docs/*.md", "!**/node_modules"],
    paths: [
      "src/index.ts",
      "src/lib/util.ts",
      "src/node_modules/x/index.ts",
      "docs/intro.md",
      "docs/api/index.md",
      "node_modules/pkg/index.js",
    ],
    mode: "tree",
  },
  {
    name: "Dotfiles",
    patterns: ["*", "src/**"],
    paths: [".env", ".gitignore", "README.md", "src/index.ts", "src/.cache/data"],
  },
  {
    name: "Ignoring case",
    patterns: ["**/*.jpg", "**/readme.md"],
    paths: [
      "README.md",
      "photos/beach.jpg",
      "photos/Sunset.JPG",
      "photos/notes.txt",
      "docs/Readme.md",
    ],
    caseInsensitive: true,
  },
];

const patterns = ref("");
const paths = ref("");
const dot = ref(false);
const caseInsensitive = ref(false);
const mode = ref<Mode>("list");
const copied = ref(false);

function load(example: Example) {
  patterns.value = example.patterns.join("\n");
  paths.value = example.paths.join("\n");
  dot.value = example.dot ?? false;
  caseInsensitive.value = example.caseInsensitive ?? false;
  mode.value = example.mode ?? "list";
}
load(EXAMPLES[0]);

// The example on screen, while nothing but the view has changed.
const active = computed(() =>
  EXAMPLES.find(
    (example) =>
      patterns.value === example.patterns.join("\n") &&
      paths.value === example.paths.join("\n") &&
      dot.value === (example.dot ?? false) &&
      caseInsensitive.value === (example.caseInsensitive ?? false),
  ),
);

const patternLines = computed(() => patterns.value.split("\n"));
const pathLines = computed(() => paths.value.split("\n"));

interface Problem {
  line: number;
  text: string;
  at: number;
  message: string;
}

const MESSAGES: Record<GlobError["kind"], (e: GlobError) => string> = {
  Empty: () => "Nothing follows the `!`.",
  EmptyPatternSet: () => "Type a pattern.",
  TooLong: (e) => `This pattern is ${e.len} bytes long, and the limit is ${e.max}.`,
  UnterminatedClass: () =>
    "This `[` is never closed. Close it with `]` before the next `/`, or write `\\[` to match a `[`.",
  UnterminatedBrace: () =>
    "This `{` is never closed. Close it with `}`, or write `\\{` to match a `{`.",
  TrailingBackslash: () => "A `\\` at the end has nothing to escape. Write `\\\\` to match a `\\`.",
  EscapedSeparator: () =>
    "`\\/` can never match, because a name cannot hold a `/`. Write a plain `/`.",
  BraceNestingTooDeep: (e) => `Braces are nested more than ${e.max} levels deep.`,
  InvalidRange: (e) =>
    `The range \`${String.fromCodePoint(e.low!)}-${String.fromCodePoint(e.high!)}\` runs backwards. Put the smaller end first.`,
  NegatedInUnion: () => "A list of patterns cannot hold a `!` pattern.",
};

const REFUSED = {
  LeadingSlash: "A pattern cannot start with `/`. Patterns are relative to the folder.",
  AboveBase: "This `..` goes above the folder.",
  DotDotAfterWildcard: "`..` must follow a name without wildcards.",
};

interface Member {
  line: number;
  body: string;
}

// The lines as @globstar/walk reads them (WALKER_SPEC §4): a line that starts with
// `!` excludes, and the others select.
const compiled = computed(() => {
  const select: Member[] = [];
  const exclude: Member[] = [];
  for (const [line, raw] of patternLines.value.entries()) {
    if (!raw.isWellFormed()) {
      const at = /\p{Cs}/u.exec(raw)!.index;
      const message = "This line holds a lone surrogate: half of a UTF-16 pair.";
      const problem = { line, text: raw, at, message };
      return { selector: null, excluder: null, lines: 0, problem };
    }
    const split = raw === "" ? null : splitBangs(raw);
    if (split === null) continue;
    if (split.refused) {
      const message = REFUSED[split.refused];
      const problem = { line, text: raw, at: split.at, message };
      return { selector: null, excluder: null, lines: 0, problem };
    }
    (split.bangs % 2 ? exclude : select).push({ line, body: split.body });
  }
  const build = (members: Member[], dotted: boolean) =>
    members.length === 0
      ? null
      : compileMatcher(
          members.map((m) => m.body),
          { dot: dotted, caseInsensitive: caseInsensitive.value },
        );
  let group = select;
  try {
    const selector = build(select, dot.value);
    group = exclude;
    const excluder = build(exclude, true);
    return { selector, excluder, lines: select.length + exclude.length, problem: null };
  } catch (e) {
    if (!(e instanceof GlobError)) throw e;
    const { line, body } = group[e.index ?? 0];
    const at = e.at ?? body.length - 1;
    const problem: Problem = { line, text: body, at, message: MESSAGES[e.kind](e) };
    return { selector: null, excluder: null, lines: 0, problem };
  }
});

type Verdict = "match" | "excluded" | "skipped" | "";

const LABELS: Record<Verdict, [string, string]> = {
  match: ["✓ match", ""],
  excluded: ["excluded", ""],
  skipped: ["skipped", ": no match inside"],
  "": ["", ""],
};

// What a walk does with a folder (WALKER_SPEC §6.1): it skips one that an
// exclude matches, with or without its `/`, or that holds nothing the
// patterns can match, and never reads below a skipped one.
function folder(path: string): Verdict {
  const { selector, excluder } = compiled.value;
  if (excluder?.match(path) || excluder?.match(`${path}/`)) return "excluded";
  return selector!.matchDir(path).mayMatchBelow() ? "" : "skipped";
}

// A walk returns a file that matches and that no exclude matches.
function file(path: string): Verdict {
  const { selector, excluder } = compiled.value;
  if (!selector!.match(path)) return "";
  return excluder?.match(path) ? "excluded" : "match";
}

// A line that ends in `/` names a folder.
function parse(line: string) {
  const names = line.split("/").filter((name) => name !== "" && name !== ".");
  return { names, dir: line.endsWith("/") };
}

// In the list each line stands alone, so the folders on its way come first.
const results = computed(() =>
  pathLines.value.map((line): Verdict => {
    const { names, dir } = parse(line);
    if (compiled.value.selector === null || names.length === 0) return "";
    const path = names.join("/");
    const folders = dir ? names.length : names.length - 1;
    for (let i = 1; i <= folders; i++) {
      const why = folder(names.slice(0, i).join("/"));
      if (why === "") continue;
      if (dir) return why;
      return why === "excluded" && file(path) !== "" ? "excluded" : "";
    }
    return dir ? "" : file(path);
  }),
);

const files = computed(
  () =>
    pathLines.value.filter((line) => {
      const { names, dir } = parse(line);
      return names.length > 0 && !dir;
    }).length,
);
const hits = computed(() => results.value.filter((r) => r === "match").length);

interface Node {
  name: string;
  path: string;
  dir: boolean;
  children: Map<string, Node>;
}

// The names on a line's way are folders too.
const tree = computed(() => {
  const root: Node = { name: "", path: "", dir: true, children: new Map() };
  for (const line of pathLines.value) {
    const { names, dir } = parse(line);
    let node = root;
    names.forEach((name, i) => {
      let child = node.children.get(name);
      if (child === undefined) {
        const path = node === root ? name : `${node.path}/${name}`;
        child = { name, path, dir: false, children: new Map() };
        node.children.set(name, child);
      }
      if (i < names.length - 1 || dir) child.dir = true;
      node = child;
    });
  }
  return root;
});

interface Row {
  depth: number;
  name: string;
  dir: boolean;
  verdict: Verdict;
  unread: boolean;
}

const rows = computed(() => {
  const ready = compiled.value.selector !== null;
  const out: Row[] = [];
  const visit = (node: Node, depth: number, unread: boolean) => {
    const children = [...node.children.values()].sort(
      (a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name),
    );
    for (const child of children) {
      let verdict: Verdict = "";
      if (ready && !unread) verdict = child.dir ? folder(child.path) : file(child.path);
      out.push({ depth, name: child.name, dir: child.dir, verdict, unread });
      if (child.dir) visit(child, depth + 1, unread || verdict !== "");
    }
  };
  visit(tree.value, 0, false);
  return out;
});

const LINE = 24;
const PAD = 12;
const height = (lines: number, min: number) => `${Math.max(lines + 1, min) * LINE + 2 * PAD}px`;

interface Saved {
  p: string;
  f: string;
  d: boolean;
  c: boolean;
  m: Mode;
}

function encode(text: string): string {
  let binary = "";
  for (const b of new TextEncoder().encode(text)) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decode(text: string): string {
  const binary = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
  return new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
}

let restored = false;

onMounted(() => {
  const hash = window.location.hash.slice(1);
  const example = EXAMPLES.find((e) => e.name.toLowerCase().replaceAll(" ", "-") === hash);
  if (example) load(example);
  try {
    if (hash.startsWith("s=")) {
      const state = JSON.parse(decode(hash.slice(2))) as Partial<Saved>;
      if (typeof state.p === "string") patterns.value = state.p;
      if (typeof state.f === "string") paths.value = state.f;
      if (typeof state.d === "boolean") dot.value = state.d;
      if (typeof state.c === "boolean") caseInsensitive.value = state.c;
      if (state.m === "list" || state.m === "tree") mode.value = state.m;
    }
  } catch {
    // A malformed link falls back to the first example.
  }
  restored = true;
});

watch([patterns, paths, dot, caseInsensitive, mode], () => {
  if (!restored) return;
  const state: Saved = {
    p: patterns.value,
    f: paths.value,
    d: dot.value,
    c: caseInsensitive.value,
    m: mode.value,
  };
  window.history.replaceState(null, "", `#s=${encode(JSON.stringify(state))}`);
});

async function copyLink() {
  try {
    await navigator.clipboard.writeText(window.location.href);
    copied.value = true;
    setTimeout(() => (copied.value = false), 1500);
  } catch {
    // The address bar still holds the link.
  }
}
</script>

<template>
  <div class="pg">
    <header class="pg-head">
      <h1>Playground</h1>
      <p>Type patterns and paths. The paths that match light up.</p>
    </header>

    <div class="pg-bar">
      <span class="pg-label">Examples</span>
      <div class="pg-items">
        <button
          v-for="example in EXAMPLES"
          :key="example.name"
          class="pg-chip"
          :class="{ on: example === active }"
          :aria-pressed="example === active"
          @click="load(example)"
        >
          {{ example.name }}
        </button>
        <button class="pg-chip pg-copy" @click="copyLink">
          {{ copied ? "Link copied" : "Copy link" }}
        </button>
      </div>
    </div>

    <div class="pg-bar pg-options">
      <span class="pg-label">Options</span>
      <div class="pg-items">
        <label>
          <input v-model="dot" type="checkbox" />
          <span><code>dot</code> wildcards also match names that start with a dot</span>
        </label>
        <label>
          <input v-model="caseInsensitive" type="checkbox" />
          <span><code>caseInsensitive</code> ignore upper and lower case</span>
        </label>
      </div>
    </div>

    <div class="pg-cols">
      <section class="pg-panel">
        <div class="pg-panel-head">
          <h2>Patterns</h2>
          <span class="pg-hint"
            >One per line. A line that starts with <code>!</code> excludes.</span
          >
        </div>
        <div class="pg-box">
          <div class="pg-scroll">
            <div class="pg-under" aria-hidden="true">
              <div
                v-for="(_, i) in patternLines"
                :key="i"
                :class="{ 'is-error': compiled.problem?.line === i }"
              />
            </div>
            <textarea
              v-model="patterns"
              :style="{ height: height(patternLines.length, 4) }"
              aria-label="Patterns"
              wrap="off"
              spellcheck="false"
              autocapitalize="off"
              autocomplete="off"
            />
          </div>
        </div>

        <div v-if="compiled.problem" class="pg-problem" role="alert">
          <code class="pg-problem-text"
            >{{ compiled.problem.text.slice(0, compiled.problem.at)
            }}<mark>{{
              compiled.problem.text.slice(compiled.problem.at, compiled.problem.at + 1)
            }}</mark
            >{{ compiled.problem.text.slice(compiled.problem.at + 1) }}</code
          >
          <p>
            <template v-for="(part, i) in compiled.problem.message.split('`')" :key="i">
              <code v-if="i % 2">{{ part }}</code>
              <template v-else>{{ part }}</template>
            </template>
          </p>
        </div>

        <p v-else-if="compiled.lines > 0 && compiled.selector === null" class="pg-info">
          No line selects files. Add one that does not start with <code>!</code>.
        </p>
      </section>

      <section class="pg-panel">
        <div class="pg-panel-head">
          <h2>Paths</h2>
          <span class="pg-hint">One per line. End a folder with <code>/</code>.</span>
          <span class="pg-tools">
            <span v-if="compiled.selector" class="pg-count">
              {{ hits }} of {{ files }} files match
            </span>
            <span class="pg-seg" role="group" aria-label="Show the paths as">
              <button :class="{ on: mode === 'list' }" @click="mode = 'list'">List</button>
              <button :class="{ on: mode === 'tree' }" @click="mode = 'tree'">Tree</button>
            </span>
          </span>
        </div>
        <div class="pg-box">
          <div v-if="mode === 'list'" class="pg-scroll">
            <div class="pg-under" aria-hidden="true">
              <div v-for="(r, i) in results" :key="i" :class="{ 'is-hit': r === 'match' }" />
            </div>
            <textarea
              v-model="paths"
              :style="{ height: height(pathLines.length, 4) }"
              aria-label="Paths"
              wrap="off"
              spellcheck="false"
              autocapitalize="off"
              autocomplete="off"
            />
            <div class="pg-gutter" aria-hidden="true">
              <div v-for="(r, i) in results" :key="i">
                <span :class="r === 'match' ? 'pg-yes' : 'pg-no'">
                  {{ LABELS[r][0] }}<span class="pg-reason">{{ LABELS[r][1] }}</span>
                </span>
              </div>
            </div>
          </div>
          <ul v-else class="pg-tree" aria-label="Paths">
            <li
              v-for="(r, i) in rows"
              :key="i"
              :class="{
                'is-match': r.verdict === 'match',
                'is-off': r.unread || (r.dir && r.verdict !== ''),
              }"
            >
              <span v-for="d in r.depth" :key="d" class="pg-indent" />
              <span class="pg-name">{{ r.dir ? `${r.name}/` : r.name }}</span>
              <span :class="r.verdict === 'match' ? 'pg-yes' : 'pg-no'">
                {{ LABELS[r.verdict][0] }}<span class="pg-reason">{{ LABELS[r.verdict][1] }}</span>
              </span>
            </li>
            <li v-if="rows.length === 0" class="pg-empty">No paths. Add some in the list.</li>
          </ul>
        </div>
      </section>
    </div>
  </div>
</template>

<style scoped>
.pg {
  --pg-line: 24px;
  --pg-pad: 12px;
  --pg-max: calc(16 * var(--pg-line) + 2 * var(--pg-pad) + 2px);
  max-width: 1152px;
  margin: 0 auto;
  padding: 48px 24px 96px;
}

.pg-head h1 {
  font-size: 32px;
  font-weight: 700;
  line-height: 40px;
  letter-spacing: -0.02em;
}

.pg-head p {
  margin-top: 8px;
  color: var(--vp-c-text-2);
  font-size: 16px;
}

.pg-bar {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin: 28px 0 12px;
}

.pg-label {
  flex: none;
  width: 68px;
  color: var(--vp-c-text-2);
  font-size: 14px;
}

.pg-items {
  display: flex;
  flex: 1;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.pg-copy {
  margin-left: auto;
}

@media (max-width: 640px) {
  .pg-bar {
    flex-direction: column;
    align-items: stretch;
  }
}

.pg-chip {
  padding: 4px 14px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 999px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  font-size: 14px;
  line-height: 22px;
  transition:
    border-color 0.2s,
    color 0.2s;
}

.pg-chip:hover,
.pg-chip.on {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
}

.pg-chip.on {
  background: var(--vp-c-brand-soft);
}

.pg-cols {
  display: grid;
  grid-template-columns: minmax(0, 5fr) minmax(0, 7fr);
  gap: 24px;
  align-items: start;
}

@media (max-width: 960px) {
  .pg-cols {
    grid-template-columns: minmax(0, 1fr);
  }
}

.pg-panel-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  min-height: 32px;
  margin-bottom: 8px;
}

.pg-panel-head h2 {
  font-size: 15px;
  font-weight: 600;
}

.pg-hint,
.pg-count {
  color: var(--vp-c-text-2);
  font-size: 13px;
}

.pg-box {
  position: relative;
  display: flex;
  border: 1px solid var(--vp-c-divider);
  max-height: var(--pg-max);
  border-radius: 10px;
  background: var(--vp-c-bg-soft);
  overflow: hidden;
  transition: border-color 0.2s;
}

.pg-box:focus-within {
  border-color: var(--vp-c-brand-1);
}

.pg-under {
  position: absolute;
  inset: var(--pg-pad) 0 auto;
  pointer-events: none;
}

.pg-under div {
  height: var(--pg-line);
}

.pg-under .is-error {
  background: var(--vp-c-danger-soft);
}

textarea {
  position: relative;
  flex: 1;
  min-width: 0;
  padding: var(--pg-pad) 16px;
  border: 0;
  background: transparent;
  color: var(--vp-c-text-1);
  font-family: var(--vp-font-family-mono);
  font-size: 14px;
  line-height: var(--pg-line);
  white-space: pre;
  overflow-x: auto;
  overflow-y: hidden;
  resize: none;
  outline: none;
}

@media (max-width: 640px) {
  textarea {
    font-size: 16px;
  }
}

.pg-tools {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-left: auto;
}

@media (max-width: 640px) {
  .pg {
    --pg-max: calc(10 * var(--pg-line) + 2 * var(--pg-pad) + 2px);
  }

  .pg-reason {
    display: none;
  }
}

.pg-scroll {
  position: relative;
  display: flex;
  flex: 1;
  align-items: flex-start;
  overflow-y: auto;
}

.pg-under .is-hit {
  background: var(--vp-c-green-soft);
}

.pg-gutter {
  position: relative;
  padding: var(--pg-pad) 16px var(--pg-pad) 8px;
  font-size: 13px;
  line-height: var(--pg-line);
  text-align: right;
  white-space: nowrap;
  pointer-events: none;
}

.pg-gutter div {
  height: var(--pg-line);
}

.pg-seg {
  display: inline-flex;
  padding: 2px;
  border-radius: 8px;
  background: var(--vp-c-default-soft);
}

.pg-seg button {
  padding: 2px 12px;
  border-radius: 6px;
  color: var(--vp-c-text-2);
  font-size: 13px;
  line-height: 22px;
}

.pg-seg button.on {
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.12);
}

.pg-tree {
  flex: 1;
  min-height: calc(4 * var(--pg-line) + 2 * var(--pg-pad));
  margin: 0;
  padding: var(--pg-pad) 0;
  list-style: none;
  overflow-y: auto;
}

.pg-tree li {
  display: flex;
  align-items: center;
  height: var(--pg-line);
  margin: 0;
  padding: 0 16px;
  font-size: 13px;
  white-space: nowrap;
}

.pg-indent {
  flex: none;
  align-self: stretch;
  width: 16px;
  margin-left: 4px;
  border-left: 1px solid var(--vp-c-divider);
}

.pg-name {
  flex: 1;
  margin-right: 8px;
  min-width: 0;
  overflow: hidden;
  color: var(--vp-c-text-1);
  font-family: var(--vp-font-family-mono);
  font-size: 14px;
  text-overflow: ellipsis;
}

.pg-tree .is-match {
  background: var(--vp-c-green-soft);
}

.pg-tree .is-off .pg-name {
  color: var(--vp-c-text-3);
}

.pg-tree .pg-empty {
  color: var(--vp-c-text-3);
}

.pg-yes {
  color: var(--vp-c-green-1);
  font-weight: 600;
}

.pg-no {
  color: var(--vp-c-text-2);
  font-weight: 500;
}

.pg-problem {
  margin-top: 12px;
  padding: 10px 14px;
  border-radius: 8px;
  background: var(--vp-c-danger-soft);
  font-size: 14px;
}

.pg-problem-text {
  font-family: var(--vp-font-family-mono);
  white-space: pre;
}

.pg-problem mark {
  border-radius: 3px;
  background: var(--vp-c-danger-3);
  color: var(--vp-c-white);
  padding: 0 2px;
}

.pg-problem p {
  margin-top: 4px;
}

.pg-problem p code {
  padding: 0 4px;
  border-radius: 4px;
  background: var(--vp-c-default-soft);
  font-family: var(--vp-font-family-mono);
  font-size: 13px;
  white-space: nowrap;
}

.pg-options {
  margin: 0 0 28px;
  font-size: 14px;
}

.pg-options .pg-items {
  gap: 8px 24px;
}

.pg-options label {
  display: flex;
  align-items: baseline;
  gap: 8px;
  cursor: pointer;
}

.pg-options span {
  color: var(--vp-c-text-2);
  font-size: 13px;
}

.pg-options code {
  margin-right: 6px;
  color: var(--vp-c-text-1);
  font-family: var(--vp-font-family-mono);
  font-size: 14px;
}

.pg-hint code,
.pg-info code {
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--vp-c-default-soft);
  color: var(--vp-c-text-2);
  font-family: var(--vp-font-family-mono);
  font-size: 12px;
}

.pg-info {
  margin-top: 12px;
  color: var(--vp-c-text-2);
  font-size: 14px;
}
</style>
