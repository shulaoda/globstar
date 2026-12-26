#!/usr/bin/env node
// Walker fuzzer: builds random trees on disk and walks each with random
// patterns and options, through the JS walker, sync and async, and the Rust
// one (`tools/difftest`).
//
// A reference written from WALKER_SPEC says what a walk should return. It
// lists the whole tree with plain fs calls, with no seeds and no pruning,
// and keeps the files that the patterns match and no ignore entry does.
// These must hold:
//
// - A pattern the spec refuses is refused.
// - No path comes twice, no file is missing, and there is none the reference
//   leaves out, except where the spec lets a seed differ (§7.3, §9.4).
// - An error comes only from the folder locked by chmod or from a path that
//   leads there, and always when the lock hides a file.
// - After an error, Rust still returns the files outside the locked folder.
// - Sync, async and Rust agree.
//
//   node scripts/fuzz-walk.mjs                     # 20 trees × 60 walks, seed 1
//   node scripts/fuzz-walk.mjs --seed 7 --trees 300
//   node scripts/fuzz-walk.mjs --cases 30          # walks per tree
//   node scripts/fuzz-walk.mjs --seed 7 --tree 12  # one tree again
//
// A failure prints the steps that built its tree, the walk and what is wrong.

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { isUtf8 } from "node:buffer";
import { spawnSync, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { compileMatcher } from "../packages/globstar/src/glob.js";
import { glob, globSync } from "../packages/globstar-walk/src/index.js";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const LINUX = process.platform === "linux";
const WINDOWS = process.platform === "win32";

function argVal(name, def) {
  const i = process.argv.indexOf(name);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : def;
}
const int = (name, def) => {
  const value = argVal(name, def);
  if (value !== null && !/^\d+$/.test(value)) {
    console.error(`[fuzz-walk] ${name} needs a whole number, got ${JSON.stringify(value)}`);
    process.exit(2);
  }
  return value === null ? null : Number(value);
};
const SEED = int("--seed", "1");
const TREES = int("--trees", "20");
const CASES = int("--cases", "60");
const ONLY = int("--tree", null);
const MAX_SHOW = 3;

const DIFFTEST = (() => {
  const args = ["build", "--quiet", "--profile", "fuzz", "-p", "difftest", "--message-format=json"];
  const r = spawnSync("cargo", args, { encoding: "utf8", maxBuffer: 1 << 26, cwd: ROOT });
  const bin = r.stdout
    .split("\n")
    .filter((l) => l.startsWith("{"))
    .map((l) => JSON.parse(l).executable)
    .find(Boolean);
  if (r.status !== 0 || bin === undefined) {
    console.error(`[fuzz-walk] building difftest failed (status=${r.status})`);
    console.error(r.stderr);
    process.exit(2);
  }
  return bin;
})();

// Each tree has a seed of its own, so that one can be built again alone.
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
let rnd;
const pick = (a) => a[Math.floor(rnd() * a.length)];
const randint = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
const chance = (p) => rnd() < p;

const NFD = "é";
const DN = [
  "a",
  "b",
  "c",
  "src",
  "lib",
  ".git",
  "node_modules",
  "é",
  NFD,
  "A",
  "x-1",
  "d~1",
  "sp ace",
];
const FN = ["x.txt", "y.ts", "z.md", ".env", "f", "!f", "README", "é.txt", NFD + ".ts"];

// Builds a random tree, and keeps the steps to print with a failure.
function buildTree(root) {
  const steps = [];
  const at = (rel) => path.join(root, rel);
  const run = (step, make) => {
    try {
      make();
      steps.push(step);
      return true;
    } catch {
      return false;
    }
  };
  fs.mkdirSync(root, { recursive: true });
  const dirs = [""];
  const files = [];
  const links = [];
  for (let i = 0; i < dirs.length && dirs.length < 40; i++) {
    const d = dirs[i];
    const depth = d === "" ? 0 : d.split("/").length;
    if (depth >= 5) continue;
    for (let k = randint(depth === 0 ? 2 : 0, 3); k > 0; k--) {
      const q = d ? d + "/" + pick(DN) : pick(DN);
      if (run(`mkdir ${q}`, () => fs.mkdirSync(at(q)))) dirs.push(q);
    }
    for (let k = randint(0, 3); k > 0; k--) {
      const q = d ? d + "/" + pick(FN) : pick(FN);
      if (run(`file ${q}`, () => fs.writeFileSync(at(q), ""))) files.push(q);
    }
  }
  const inner = dirs.filter((d) => d !== "");
  for (let k = randint(0, 4); k > 0 && inner.length > 0; k--) {
    const from = pick(dirs);
    const name = (from ? from + "/" : "") + pick(["ln" + k, pick(DN), pick(FN)]);
    const how = randint(0, 6);
    let target;
    if (how <= 2) target = path.relative(at(from), at(pick(dirs))) || ".";
    else if (how === 3 && files.length) target = path.relative(at(from), at(pick(files)));
    else if (how === 4) target = "nowhere";
    else if (how === 5) target = path.basename(name);
    else target = at(pick(dirs));
    // On Windows a link gets its type when it is made. Its target is absolute
    // here, since Windows reads a relative one from the path that reached
    // the link, which can lead out of the tree through another link.
    let type;
    if (WINDOWS) {
      target = path.resolve(at(from), target);
      const dir = fs.existsSync(target) && fs.statSync(target).isDirectory();
      type = !dir ? "file" : chance(0.5) ? "junction" : "dir";
    }
    const step = `link ${name} -> ${target}${type ? ` (${type})` : ""}`;
    if (run(step, () => fs.symlinkSync(target, at(name), type))) links.push(name);
  }
  if (!WINDOWS && chance(0.15)) {
    const d = pick(dirs);
    const q = (d ? d + "/" : "") + "pipe";
    run(`fifo ${q}`, () => execFileSync("mkfifo", [at(q)]));
  }
  if (LINUX && chance(0.3)) {
    const pre = (d) => (d ? d + "/" : "");
    const d = pick(dirs);
    const raw = (name, tail = "") =>
      Buffer.concat([Buffer.from(at(pre(d) + name)), Buffer.from([0xff]), Buffer.from(tail)]);
    run(`mkdir ${pre(d)}x<ff>`, () => fs.mkdirSync(raw("x")));
    run(`file ${pre(d)}x<ff>/in.txt`, () => fs.writeFileSync(raw("x", "/in.txt"), ""));
    run(`file ${pre(d)}k<ff>.txt`, () => fs.writeFileSync(raw("k", ".txt"), ""));
    if (chance(0.5)) {
      const to = at(pick(dirs));
      run(`link ${pre(d)}x� -> ${to}`, () => fs.symlinkSync(to, at(pre(d) + "x�")));
    }
  }
  // chmod does not lock a folder on Windows, nor for root.
  let lock = null;
  if (!WINDOWS && process.getuid?.() !== 0 && chance(0.35) && inner.length > 0) {
    lock = { rel: pick(inner), mode: pick([0o000, 0o000, 0o311, 0o644]) };
    steps.push(`chmod ${lock.mode.toString(8).padStart(3, "0")} ${lock.rel}`);
  }
  return { dirs, files, links, steps, lock };
}

// Lists the whole tree with plain fs calls, `{ rel, kind, unreadable }` per
// entry, or gives null when it is too big. Every link it meets goes to `met`.
//
// `reads` picks the links whose target is looked at (§5). With `follow` such
// a link stands for its target, and is left out when it leads nowhere.
// Without `follow` every link is a file, and one that `reads` picks is also
// a folder when it leads to one. A link whose target cannot be checked is
// unreadable, and one that closes a cycle is not entered.
function snapshot(root, { follow, reads }, met = []) {
  const nodes = [];
  const stack = [{ abs: root, rel: "", links: [], node: null }];
  while (stack.length) {
    if (nodes.length > 20000) return null;
    const frame = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(frame.abs, { withFileTypes: true, encoding: "buffer" });
    } catch (e) {
      if (frame.node) frame.node.unreadable = e.code;
      continue;
    }
    for (const entry of entries) {
      if (!isUtf8(entry.name)) continue;
      const name = entry.name.toString();
      const rel = frame.rel ? frame.rel + "/" + name : name;
      const abs = frame.abs + "/" + name;
      let typed = entry;
      const isLink = entry.isSymbolicLink();
      if (isLink) {
        met.push(rel);
        try {
          if (reads(rel)) typed = fs.statSync(abs);
        } catch (e) {
          if (!["ENOENT", "ENOTDIR", "ELOOP", "EINVAL"].includes(e.code)) {
            nodes.push({ rel, kind: follow ? "link" : "folder link", unreadable: e.code });
            continue;
          }
          if (follow) continue;
        }
        if (!follow) {
          nodes.push({ rel, kind: "file" });
          if (!typed.isDirectory()) continue;
        }
      }
      if (typed.isDirectory()) {
        const node = { rel, kind: "dir" };
        nodes.push(node);
        let links = frame.links;
        if (isLink) {
          let real;
          try {
            real = fs.realpathSync.native(abs);
          } catch {
            continue;
          }
          if (links.includes(real)) continue;
          links = links.concat(real);
        }
        stack.push({ abs, rel, links, node });
      } else if (typed.isFile()) {
        nodes.push({ rel, kind: "file" });
      }
    }
  }
  return nodes;
}

// Picks the links whose target a walk looks at: all of them when links are
// followed, else those on a named path (§5.2). Each expansion of a positive
// pattern names the folders on the way to its static prefix, and the prefix
// too unless the expansion ends there. Null when a pattern does not compile.
const FOLLOWED = { follow: true, reads: () => true };
function linkReader(c) {
  if (c.follow) return { ...FOLLOWED };
  const named = new Set();
  try {
    for (const raw of c.patterns) {
      const x = split(raw);
      if (!x || x.bangs & 1) continue;
      compileMatcher(x.body);
      for (const e of expansions(x.body)) {
        const m = compileMatcher(e.replace(/^!/, "\\!"), { caseInsensitive: c.ci });
        for (const prefix of m.staticPrefixes()) {
          const segs = prefix.split("/");
          if (!m.matchDir(prefix).mayMatchBelow()) segs.pop();
          for (let i = 1; i <= segs.length; i++) named.add(segs.slice(0, i).join("/"));
        }
      }
    }
  } catch {
    return null;
  }
  named.delete("");
  // §7.3: without caseInsensitive, a case-insensitive disk still opens a seed
  // that is spelled in another case, so the walk may enter a link there that
  // no named path matches. `spell` picks those links too.
  const folded = new Set([...named].map(fold));
  const spell = caseInsensitiveFs &&
    !c.ci && { follow: false, reads: (rel) => folded.has(fold(rel)) };
  // GLOB_SPEC §13: a character matches its other cases, but ASCII never
  // matches a character past it.
  const same = (a, b) =>
    a === b ||
    (a < "\x80" === b < "\x80" &&
      new RegExp(`^\\u{${a.codePointAt(0).toString(16)}}$`, "iu").test(b));
  const reads = (rel) =>
    named.has(rel) ||
    (c.ci &&
      [...named].some((n) => {
        const [x, r] = [[...n], [...rel]];
        return x.length === r.length && x.every((ch, i) => same(ch, r[i]));
      }));
  return { follow: false, reads, spell };
}

// WALKER_SPEC §4.3: drops empty and `.` segments, takes back the name before
// a `..`, and reads a trailing `/` as `/**`. Null when nothing is left, and
// undefined for a `..` that the walker refuses. A `!` that comes to the front
// this way is escaped, since it is part of a name (§4.2).
function normalize(raw) {
  const segs = [];
  for (const x of raw.split("/")) {
    if (x === "..") {
      if (segs.length === 0 || /[*?[\]{},\\]/.test(segs.at(-1))) return undefined;
      segs.pop();
    } else if (x !== "" && x !== ".") {
      segs.push(x);
    }
  }
  const folder = raw.endsWith("/");
  if (segs.length === 0) return raw === "" ? "" : folder ? "**" : null;
  const body = segs.join("/") + (folder ? "/**" : "");
  return body.startsWith("!") ? "\\" + body : body;
}

// Checks the rule of §4.3 for a `..` beside a brace. Resolving the written
// `.`, `..` and empty segments first and expanding the braces after must give
// the same patterns as expanding first and resolving in each. Only for
// patterns with a brace and without a class or an escape.
function readsAsExpanded(raw, body) {
  if (!raw.includes("{") || /[[\\]/.test(raw + body)) return true;
  const [drop, back] = ["\u0001", "\u0002"];
  const marked = raw.split("/").map((s) => (s === ".." ? back : s === "" || s === "." ? drop : s));
  if (raw.endsWith("/")) marked.push("**");
  const written = expansions(marked.join("/")).map((e) => {
    const out = [];
    for (const s of e.split("/")) {
      if (s === back) {
        if (out.pop() === undefined) return "<above>";
      } else if (s !== drop) out.push(s);
    }
    return out.join("/");
  });
  const [a, b] = [new Set(written), new Set(expansions(body))];
  return a.size === b.size && [...a].every((x) => b.has(x));
}

// Every expansion of a pattern's braces, as text. A brace with one branch is
// literal (GLOB_SPEC §10.4).
function expansions(s) {
  const open = s.indexOf("{");
  if (open < 0) return [s];
  const cuts = [open];
  for (let i = open, depth = 0; i < s.length; i++) {
    if (s[i] === "{") depth++;
    else if (s[i] === "," && depth === 1) cuts.push(i);
    else if (s[i] === "}" && --depth === 0) {
      const alts =
        cuts.length === 1
          ? expansions(s.slice(open + 1, i)).map((m) => `{${m}}`)
          : [...cuts, i].slice(1).flatMap((c, k) => expansions(s.slice(cuts[k] + 1, c)));
      const rest = expansions(s.slice(i + 1));
      return alts.flatMap((a) => rest.map((r) => s.slice(0, open) + a + r));
    }
  }
  return [s];
}

// WALKER_SPEC §4.2: counts the leading `!`s and normalizes the rest. Null and
// undefined as in `normalize`, and undefined for a leading `/` too.
function split(raw) {
  const bangs = /^!*/.exec(raw)[0].length;
  if (raw[bangs] === "/") return undefined;
  const body = normalize(raw.slice(bangs));
  return typeof body === "string" ? { bangs, body } : body;
}

function rules(c) {
  const compile = (list, dot) =>
    list.length ? compileMatcher(list, { dot, caseInsensitive: c.ci }) : null;
  const pos = [];
  const ign = [];
  for (const raw of c.patterns) {
    const x = split(raw);
    if (x) (x.bangs & 1 ? ign : pos).push(x.body);
  }
  for (const raw of c.ignore) {
    const n = normalize(raw);
    if (typeof n === "string") ign.push(n);
  }
  return {
    positive: compile(pos, c.dot),
    // §4.4: the ignore set is compiled with `dot` on.
    ignore: compile(ign, true),
  };
}

// WALKER_SPEC §3.2: the files that the patterns match and no ignore entry
// does. A link that is not followed is a file. When its target cannot be
// checked, it counts only if everything below it is ignored, since the walk
// then does not look at the target (§5.3).
function select(r, nodes) {
  const files = new Set();
  for (const n of nodes) {
    const file =
      n.kind === "file" ||
      (n.kind === "folder link" && r.ignore?.matchDir(n.rel).matchesAllBelow());
    if (file && r.positive?.match(n.rel) && !r.ignore?.match(n.rel)) files.add(n.rel);
  }
  return files;
}

// WALKER_SPEC §5.3, §6.1: the entries the walk may open. A folder is not read
// when everything below it is ignored. The target of a followed link is not
// looked at when the link is ignored as a file as well. A snapshot lists a
// folder before its entries.
function opened(r, nodes) {
  if (!r.ignore) return nodes;
  const gone = new Set();
  return nodes.filter((n) => {
    const parent = n.rel.slice(0, Math.max(0, n.rel.lastIndexOf("/")));
    const out =
      gone.has(parent) ||
      (n.kind !== "file" &&
        r.ignore.matchDir(n.rel).matchesAllBelow() &&
        (n.kind !== "link" || r.ignore.match(n.rel)));
    if (out) gone.add(n.rel);
    return !out;
  });
}

function genCase(t) {
  const dirs = t.dirs.filter((d) => d !== "");
  const anyDir = () => (dirs.length ? pick(dirs) : "a");
  const someFile = () => pick(t.files.length ? t.files : ["a"]);
  const patterns = [];
  for (let k = randint(1, 12); k > 0; k--) {
    const how = randint(0, 15);
    const d = anyDir();
    if (how <= 2 && t.files.length) patterns.push(pick(["", "./"]) + pick(t.files));
    else if (how === 3)
      patterns.push(
        d +
          pick([
            "/*",
            "/*.txt",
            "/**",
            "/**/*.ts",
            "/{x.txt,y.ts}",
            "/",
            "/.",
            "/**/",
            "/*/",
            "/zz/..",
          ]),
      );
    else if (how === 4)
      patterns.push(d + "/" + pick(["zz", "missing/x.txt", "x.txt/y", "pipe", "pipe/x"]));
    else if (how === 5 && t.links.length)
      patterns.push(pick(t.links) + pick(["/x.txt", "/*", "/a/*", "", "/**", "/ln1/*"]));
    else if (how === 6) patterns.push("!" + someFile());
    else if (how === 7) patterns.push("!" + anyDir() + pick(["", "/", "/**"]));
    else if (how === 8)
      patterns.push(
        pick([d.toUpperCase(), d.normalize("NFC"), d.normalize("NFD")]) + "/" + pick(FN),
      );
    else if (how === 9)
      patterns.push(
        pick([
          "**/*.txt",
          "**/x.txt",
          "*",
          "**",
          "**/*",
          "*/*",
          "**/.env",
          "[a-z]*/**",
          ".",
          "./",
          "!./",
        ]),
      );
    else if (how === 10) {
      // A branch may end in `..`, `.` or an empty segment, or hold a `..`
      // after a name (§4.3).
      const side = () =>
        anyDir() + (chance(0.3) ? pick(["/..", "/.", "/", "/../" + anyDir()]) : "");
      patterns.push(`{${side()},${side()}}/${pick(["*", "x.txt", "**/*.ts"])}`);
    } else if (how === 11) patterns.push(pick(["./", ".//", "", "zz/../"]) + d + "/" + pick(FN));
    else if (how === 12) patterns.push(d + "/" + pick(DN) + "/" + pick(FN));
    else if (how === 13) patterns.push("x�/" + pick(["*", "in.txt"]));
    else if (how === 14 && chance(0.1))
      patterns.push(
        pick(["[z-a]", "{a", "!", "\\", "/x", "!/x", "./!x", "../x", "a/../../x", "*/../x"]),
      );
    else patterns.push(d + "/" + pick(DN) + "/" + pick(DN) + "/" + pick(FN));
  }
  // Sometimes the plain patterns become the branches of one brace, which
  // selects the same files.
  const plain = patterns.filter((p) => !/[{[\\!]|(^|\/)\.{0,2}(\/|$)/.test(p));
  if (plain.length > 1 && chance(0.3)) {
    const rest = patterns.filter((p) => !plain.includes(p));
    patterns.splice(0, Infinity, `{${plain.join()}}`, ...rest);
  }
  const ignore = chance(0.35)
    ? Array.from({ length: randint(1, 3) }, () =>
        pick([
          anyDir(),
          anyDir() + "/",
          anyDir() + "/**",
          "**/node_modules/**",
          "**/.git",
          "**/b",
          "*.md",
          "**/x.txt",
          "**/" + pick(DN) + "/",
          someFile(),
          anyDir() + "/*",
          anyDir() + "/?*",
          someFile() + "/",
          t.links.length ? pick(t.links) + pick(["", "/"]) : someFile(),
        ]),
      )
    : [];
  return { patterns, ignore, dot: chance(0.5), ci: chance(0.3), follow: chance(0.7) };
}

function escapeBytes(bytes) {
  let out = "";
  for (const b of bytes) {
    if (b === 0x5c) out += "\\\\";
    else if (b >= 0x20 && b <= 0x7e) out += String.fromCharCode(b);
    else out += "\\x" + b.toString(16).padStart(2, "0");
  }
  return out;
}
const wire = (s) => escapeBytes(Buffer.from(s));
const unwire = (s) =>
  Buffer.from(
    s.replace(/\\(\\|x[0-9a-f]{2})/g, (_, e) =>
      e === "\\" ? "\\" : String.fromCharCode(parseInt(e.slice(1), 16)),
    ),
    "latin1",
  ).toString();

// One Rust process per tree, with all its walks on stdin. It has a time
// limit, so that a hang is a failure.
function runRust(root, cases) {
  const lines = cases.map((c) => {
    const flags = `${+c.dot}${+c.ci}${+c.follow}`;
    const fields = [...c.ignore, ...c.patterns].map(wire);
    return `w\t${flags}\t${wire(root)}\t${c.ignore.length}\t${fields.join("\t")}`;
  });
  const r = spawnSync(DIFFTEST, [], {
    input: lines.join("\n") + "\n",
    encoding: "utf8",
    maxBuffer: 1 << 30,
    timeout: 120_000,
  });
  const out = r.stdout.split("\n").slice(0, -1);
  if (r.status !== 0 || out.length !== cases.length)
    return { crash: r.error?.message ?? r.stderr.slice(0, 2000) };
  return {
    answers: out.map((line) => {
      if (line.startsWith("pat:")) return { pattern: unwire(line.slice(4)) };
      if (!line.startsWith("ok")) return { other: line };
      const items = line.split("\t").slice(1);
      const of = (tag) =>
        items.filter((x) => x.startsWith(tag + ":")).map((x) => unwire(x.slice(tag.length + 1)));
      return { files: of("F"), errors: of("io") };
    }),
  };
}

const slash = (p) => String(p).replaceAll("\\", "/");
let rootSlash;
const relOf = (p) => {
  p = slash(p);
  return p === rootSlash
    ? "."
    : p.startsWith(rootSlash + "/")
      ? p.slice(rootSlash.length + 1)
      : "<outside>" + p;
};
async function outcome(fn, map = (p) => p) {
  try {
    return { ok: (await fn()).map(map) };
  } catch (err) {
    return { err };
  }
}
const errKey = (e) =>
  e?.name === "WalkError"
    ? `${e.kind} ${e.kind === "Io" ? `${relOf(e.path)} ${e.cause?.code ?? ""}` : e.pattern}`
    : `raw ${e?.constructor?.name}: ${e?.message}`;

const dupes = (list) => list.filter((x, i) => list.indexOf(x) !== i);
const fold = (x) => x.toLowerCase().normalize("NFC");

const TMP = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "globstar-fuzz-walk-")));
const caseInsensitiveFs = (() => {
  fs.writeFileSync(path.join(TMP, "Q"), "");
  const yes = fs.existsSync(path.join(TMP, "q"));
  fs.rmSync(path.join(TMP, "Q"));
  return yes;
})();
const below = (rel, tops) => {
  const f = caseInsensitiveFs ? fold : (x) => x;
  return tops.some((r) => f(rel) === f(r) || f(rel).startsWith(f(r) + "/"));
};

const stats = { trees: 0, walks: 0, skipped: 0, bad: 0, kinds: {} };
const shown = [];
function report(kind, k, t, c, detail) {
  stats.bad++;
  stats.kinds[kind] = (stats.kinds[kind] ?? 0) + 1;
  if (stats.kinds[kind] <= MAX_SHOW) shown.push({ kind, k, steps: t.steps, c, detail });
}

async function fuzzTree(k) {
  rnd = rng(SEED * 1_000_003 + k);
  const root = path.join(TMP, `t${k}`);
  rootSlash = slash(root);
  const t = buildTree(root);
  const cases = Array.from({ length: CASES }, () => genCase(t));
  // Walks that look at the same links share one view, a snapshot of the
  // tree. The view with links followed is always taken: it meets every link
  // that another can, and holds the spellings a seed may return (§7.3).
  const readers = [{ ...FOLLOWED }, ...cases.map(linkReader)];
  const spells = readers.map((r) => r?.spell);
  const met = [];
  const followed = snapshot(root, FOLLOWED, met);
  for (const r of [...readers, ...spells])
    if (r) r.key = JSON.stringify([r.follow, ...met.filter(r.reads)]);
  const views = (list, out = new Map()) => {
    for (const r of list) if (r && !out.has(r.key)) out.set(r.key, snapshot(root, r));
    return out;
  };
  // A `spell` view only widens what a walk may return, so it is taken once,
  // before a folder is locked.
  const open = views([...readers, ...spells], new Map([[readers[0].key, followed]]));
  const lockAbs = t.lock ? path.join(root, t.lock.rel) : null;
  if (lockAbs) fs.chmodSync(lockAbs, t.lock.mode);
  try {
    const locked = t.lock ? views(readers) : open;
    if ([...open.values(), ...locked.values()].some((v) => !v)) {
      stats.skipped++;
      return;
    }
    stats.trees++;
    // Whether a path leads to the locked folder or through it. A link may
    // lead there too, and a path past the folder does not resolve.
    const lockReal = lockAbs && fs.realpathSync(lockAbs);
    const reachesLock = (rel) => {
      try {
        return lockReal !== null && fs.realpathSync(path.join(root, rel)) === lockReal;
      } catch (e) {
        return e.code === "EACCES";
      }
    };
    const routes = new Map();
    const rust = runRust(root, cases);
    if (rust.crash) {
      report("rust-crash", k, t, cases[0], rust.crash);
      return;
    }
    for (const [i, c] of cases.entries()) {
      stats.walks++;
      const opts = {
        cwd: root,
        ignore: c.ignore,
        dot: c.dot,
        caseInsensitive: c.ci,
        followSymlinks: c.follow,
      };
      // Sync returns relative paths, the default, and async absolute ones.
      const js = await outcome(() => globSync(c.patterns, opts));
      const jsAsync = await outcome(() => glob(c.patterns, { ...opts, absolute: true }), relOf);
      const r = rust.answers[i];
      const problems = [];
      for (const [name, o] of [
        ["sync", js],
        ["async", jsAsync],
      ]) {
        if (o.err && o.err.name !== "WalkError")
          problems.push(["raw-throw", name, String(o.err?.stack ?? o.err)]);
      }
      if (r.other) problems.push(["rust-other", r.other]);

      // All three refuse the same pattern, or none does.
      const named = (o) => (o.err?.kind === "InvalidPattern" ? o.err.pattern : null);
      if (named(js) !== (r.pattern ?? null))
        problems.push(["pattern-error", errKey(js.err), r.pattern]);
      if (named(jsAsync) !== named(js)) problems.push(["sync-async-pattern", errKey(jsAsync.err)]);
      // §4.2, §4.3: what the spec refuses is refused.
      const refused = [
        ...c.patterns.filter((p) => split(p) === undefined),
        ...c.ignore.filter((p) => /^[!/]/.test(p) || normalize(p) === undefined),
      ];
      if (refused.length && named(js) === null) problems.push(["not-refused", refused]);
      for (const p of c.patterns) {
        const x = split(p);
        if (x && !readsAsExpanded(p.slice(x.bangs), x.body))
          problems.push(["dotdot-reading", p, x.body]);
      }
      if (named(js) !== null || r.pattern !== undefined || r.other) {
        if (problems.length) report(problems[0][0], k, t, c, problems);
        continue;
      }

      const rule = rules(c);
      const key = readers[i + 1].key;
      const nodes = locked.get(key);
      const all = open.get(key);
      const want = select(rule, nodes);
      const wantOpen = select(rule, all);
      // §7.3: with caseInsensitive a walk starts at `cwd`. Any other seed
      // opens the path as its pattern spells it, so on a case-insensitive
      // disk it can reach the locked folder by a spelling no listing holds.
      const heads = !rule.positive ? [] : c.ci ? [""] : rule.positive.staticPrefixes();
      const steps = heads.flatMap((p) =>
        p.split("/").map((_, i, s) => s.slice(0, i + 1).join("/")),
      );
      if (!routes.has(key))
        routes.set(
          key,
          nodes.filter((n) => n.kind === "dir" && reachesLock(n.rel)).map((n) => n.rel),
        );
      const tops = [...routes.get(key), ...steps.filter((p) => p && reachesLock(p))];
      const unreadable = opened(rule, nodes)
        .filter((n) => n.unreadable)
        .map((n) => n.rel);
      // Every spelling the tree holds: in the followed view, in this walk's
      // own, where a link that leads nowhere is still a file, and in its
      // `spell` view.
      const spell = readers[i + 1].spell;
      const spelled = [...followed, ...all, ...(spell ? open.get(spell.key) : [])].map(
        (n) => n.rel,
      );
      const seen = new Set(spelled);
      const seenFolded = new Set(spelled.map(fold));
      // A seed may find files past the locked folder that a listing does not
      // (§9.4). On a case-insensitive disk it returns them as the pattern
      // spells them (§7.3).
      const extraOk = (rel) =>
        below(rel, tops) ||
        (caseInsensitiveFs && !c.ci && !seen.has(rel) && seenFolded.has(fold(rel)));
      const errorDue =
        t.lock &&
        t.lock.mode !== 0o311 &&
        [...wantOpen].some((f) => below(f, unreadable) && !want.has(f));
      const check = (name, files, errs, walksOn) => {
        const d = dupes(files);
        if (d.length) problems.push(["duplicate", name, d]);
        for (const f of files)
          if (!want.has(f) && !extraOk(f)) problems.push(["extra-file", name, f]);
        if (errs) {
          for (const e of errs) {
            if (!below(e.rel, tops) && !below(e.rel, unreadable))
              problems.push(["spurious-error", name, e.key]);
          }
          if (walksOn) {
            for (const f of want) {
              if (!below(f, tops) && !files.includes(f))
                problems.push(["missing-after-error", name, f]);
            }
          }
        } else {
          for (const f of want) if (!files.includes(f)) problems.push(["missing-file", name, f]);
          if (errorDue) problems.push(["error-hidden", name, unreadable]);
        }
      };
      const jsErrs = (o) =>
        o.err
          ? [{ rel: o.err.kind === "Io" ? relOf(o.err.path) : "<raw>", key: errKey(o.err) }]
          : null;
      check("sync", js.ok ?? [], jsErrs(js), false);
      check("async", jsAsync.ok ?? [], jsErrs(jsAsync), false);
      const rustErrs = r.errors.length ? r.errors.map((rel) => ({ rel, key: `io ${rel}` })) : null;
      check("rust", r.files, rustErrs, true);

      const sorted = (list) => JSON.stringify([...list].sort((a, b) => (a < b ? -1 : +(a > b))));
      if (!!js.err !== !!jsAsync.err)
        problems.push(["sync-async-error", errKey(js.err), errKey(jsAsync.err)]);
      if (js.ok && jsAsync.ok && sorted(js.ok) !== sorted(jsAsync.ok))
        problems.push(["sync-async", js.ok, jsAsync.ok]);
      if (!!js.err !== !!rustErrs) problems.push(["js-rust-error", errKey(js.err), r.errors]);
      if (js.ok && !rustErrs && sorted(js.ok) !== sorted(r.files))
        problems.push(["js-rust", js.ok, r.files]);
      if (problems.length) report(problems[0][0], k, t, c, problems);
    }
  } finally {
    if (lockAbs) fs.chmodSync(lockAbs, 0o755);
    fs.rmSync(root, { recursive: true, force: true });
  }
}

try {
  for (let k = ONLY ?? 0; k < (ONLY === null ? TREES : ONLY + 1); k++) await fuzzTree(k);
} finally {
  fs.rmSync(TMP, { recursive: true, force: true });
}

for (const x of shown) {
  console.log("=".repeat(72));
  console.log(
    `${x.kind}: seed ${SEED}, tree ${x.k} (node scripts/fuzz-walk.mjs --seed ${SEED} --tree ${x.k})`,
  );
  console.log("walk", JSON.stringify(x.c));
  console.log("what", JSON.stringify(x.detail).slice(0, 3000));
  console.log("tree\n  " + x.steps.join("\n  "));
}
const kinds = Object.entries(stats.kinds).map(([kind, n]) => `${kind} ${n}`);
console.log(
  `[fuzz-walk] seed ${SEED}: ${stats.trees} trees, ${stats.walks} walks, ${stats.skipped} trees too big, ` +
    `${stats.bad} bad${kinds.length ? ` (${kinds.join(", ")})` : ""}, ${process.platform}${caseInsensitiveFs ? ", case-insensitive" : ""}`,
);
process.exit(stats.bad > 0 ? 1 : 0);
