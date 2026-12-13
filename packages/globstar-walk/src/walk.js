import { isUtf8 } from "node:buffer";
import * as fs from "node:fs";
import * as path from "node:path";
import { compileMatcher, DirMatch, GlobError, MAX_PATTERN_LEN } from "@globstar/core";
import { WalkError } from "./error.js";
import { normalizeOptions, normalizePattern, splitBangs, typeName } from "./options.js";

const WINDOWS = process.platform === "win32";

export async function glob(patterns, options) {
  const ctx = prepare(patterns, options);
  if (ctx === null) return [];
  const out = ctx.seedResults;
  if (ctx.seedFrames.length === 0) return out;

  return new Promise((resolve, reject) => {
    let pending = 0;
    let failed = false;
    const submit = (frame) => {
      pending++;
      fs.readdir(frame.absolute, { withFileTypes: true }, (err, dirents) => {
        pending--;
        if (failed) return;
        try {
          dirents = listing(frame.absolute, err, dirents);
        } catch (e) {
          failed = true;
          reject(e);
          return;
        }
        if (dirents !== null) processDirents(ctx, dirents, frame, out, descendShim);
        if (pending === 0) resolve(out);
      });
    };
    const descendShim = { push: submit };

    for (let i = 0; i < ctx.seedFrames.length; i++) submit(ctx.seedFrames[i]);
  });
}

export function globSync(patterns, options) {
  const ctx = prepare(patterns, options);
  if (ctx === null) return [];

  const out = ctx.seedResults;
  const stack = ctx.seedFrames.slice().reverse();
  const descend = [];
  while (stack.length > 0) {
    const frame = stack.pop();
    let dirents;
    let err = null;
    try {
      dirents = fs.readdirSync(frame.absolute, { withFileTypes: true });
    } catch (cause) {
      err = cause;
    }
    dirents = listing(frame.absolute, err, dirents);
    if (dirents === null) continue;
    descend.length = 0;
    processDirents(ctx, dirents, frame, out, descend);
    for (let i = descend.length - 1; i >= 0; i--) stack.push(descend[i]);
  }
  return out;
}

function prepare(patterns, optsInput) {
  const opts = normalizeOptions(optsInput);
  const matcherOpts = { dot: opts.dot, caseInsensitive: opts.caseInsensitive };

  const list =
    typeof patterns !== "string" &&
    !(patterns instanceof String) &&
    patterns != null &&
    typeof patterns[Symbol.iterator] === "function"
      ? [...patterns]
      : [patterns];
  const positives = [];
  const negatives = [];
  for (let i = 0; i < list.length; i++) {
    const raw = list[i];
    if (typeof raw !== "string") {
      throw new TypeError(`pattern must be a string, got ${typeName(raw)}`);
    }
    checkLength(raw);
    const split = splitBangs(raw);
    if (split === null) continue;
    if (split.refused) {
      throw new WalkError("InvalidPattern", { pattern: raw, reason: REFUSED[split.refused] });
    }
    (split.bangs & 1 ? negatives : positives).push({ raw, body: split.body });
  }

  let matcher = compileUnion(positives, matcherOpts);
  const files = positives.filter((p) => !p.body.endsWith("/"));
  if (files.length < positives.length) matcher = compileUnion(files, matcherOpts);
  const ignorePatterns = [];
  for (const raw of opts.ignore) {
    checkLength(raw);
    const n = normalizePattern(raw);
    if (n === null) continue;
    if (n.refused) {
      throw new WalkError("InvalidPattern", { pattern: raw, reason: REFUSED[n.refused] });
    }
    if (n.body.startsWith("!")) {
      throw new WalkError("InvalidPattern", {
        pattern: raw,
        reason:
          "an ignore entry cannot start with `!` (it would ignore everything else); " +
          "list what to ignore, and write `\\!` for a name that starts with `!`",
      });
    }
    ignorePatterns.push({ raw, body: n.body });
  }
  for (const n of negatives) ignorePatterns.push(n);
  const ignore = compileUnion(ignorePatterns, matcherOpts);

  let cwd;
  let cwdStat;
  try {
    cwd = path.resolve(opts.cwd);
    cwdStat = fs.statSync(cwd);
  } catch (cause) {
    throw new WalkError("Io", { path: cwd ?? opts.cwd, cause });
  }
  if (!cwdStat.isDirectory()) {
    throw new WalkError("Io", {
      path: cwd,
      cause: new Error("cwd is not a directory"),
    });
  }
  if (matcher === null) return null;

  const ctx = {
    matcher,
    ignore,
    cwd,
    followSymlinks: opts.followSymlinks,
    absolute: opts.absolute,
    named: opts.followSymlinks
      ? null
      : compileUnion(namedPaths(positives, matcherOpts), matcherOpts),
    seedFrames: [],
    seedResults: [],
  };
  initFromPrefixes(ctx);
  return ctx;
}

function initFromPrefixes(ctx) {
  const listings = new Map();
  const trail = [];
  for (const bytes of ctx.matcher.staticPrefixes()) {
    let frame = { absolute: ctx.cwd, relative: "", links: [] };
    const prefix = Buffer.from(bytes).toString();
    if (prefix === "") {
      ctx.seedFrames.push(frame);
      continue;
    }
    const parts = WINDOWS ? prefix.split(/[/\\]/) : prefix.split("/");
    if (parts.some((p) => p === "" || p === ".." || p === ".")) continue;
    for (let i = 0; i < parts.length && frame !== undefined; i++) {
      const name = parts[i];
      const abs = withSep(frame.absolute) + name;
      const last = i === parts.length - 1;
      if (!last) {
        if (i < trail.length && trail[i][0] === abs) {
          frame = trail[i][1];
          continue;
        }
        trail.length = i;
        trail.push([abs, undefined]);
      }
      const opensAnother = /[\u0080-\uffff]/.test(name) || (WINDOWS && win32Rewrites(name));
      if (opensAnother && !listed(listings, frame.absolute, name)) break;
      let entry;
      try {
        entry = fs.lstatSync(abs);
      } catch (cause) {
        if (nothingThere(cause, listings, frame.absolute, name)) break;
        throw new WalkError("Io", { path: abs, cause });
      }
      entry.name = name;
      const below = [];
      processDirents(ctx, [entry], frame, last ? ctx.seedResults : [], below);
      if (last) ctx.seedFrames.push(...below);
      else trail[i][1] = below[0];
      frame = below[0];
    }
  }
}

function processDirents(ctx, dirents, frame, results, descend) {
  const matcher = ctx.matcher;
  const ignore = ctx.ignore;
  const followSymlinks = ctx.followSymlinks;
  const absolute = ctx.absolute;
  const named = ctx.named;
  const links = frame.links;
  const relHead = frame.relative === "" ? "" : frame.relative + "/";
  const absHead = withSep(frame.absolute);

  for (let i = 0; i < dirents.length; i++) {
    const dirent = dirents[i];
    const name = dirent.name;
    const childRel = relHead + name;

    if (ignore !== null && ignore.match(childRel)) continue;

    let target = null;
    if (dirent.isSymbolicLink() && (followSymlinks || named?.match(childRel))) {
      try {
        target = fs.statSync(absHead + name);
      } catch {}
    }
    const typed = target ?? dirent;
    if (!typed.isDirectory() && !typed.isFile() && !typed.isSymbolicLink()) continue;

    if (!typed.isDirectory()) {
      if (matcher.match(childRel)) results.push(absolute ? absHead + name : childRel);
      continue;
    }
    if (ignore !== null && ignore.match(childRel + "/")) continue;
    if (!DirMatch.mayMatchBelow(matcher.matchDir(childRel))) continue;
    const childAbs = absHead + name;
    let childLinks = links;
    if (target !== null) {
      const link = linkToDescend(links, childAbs, target);
      if (link === null) continue;
      childLinks = links.concat(link);
    }
    descend.push({ absolute: childAbs, relative: childRel, links: childLinks });
  }
}

function namedPaths(positives, opts) {
  const named = [];
  for (const { raw, body } of positives) {
    for (const bytes of compileMatcher(body, opts).staticPrefixes()) {
      const prefix = Buffer.from(bytes)
        .toString()
        .replace(/^!|[*?\\[{]/g, "\\$&");
      const ends = [...prefix.matchAll(/\//g)].map((m) => m.index).concat(prefix.length);
      for (const end of ends) if (end > 0) named.push({ raw, body: prefix.slice(0, end) });
    }
  }
  return named;
}

function linkToDescend(links, abs, stat) {
  if (WINDOWS) {
    const canonical = realpath(abs);
    if (canonical === null) return null;
    for (let i = 0; i < links.length; i++) if (links[i].canonical === canonical) return null;
    return { canonical };
  }
  const { dev, ino } = stat;
  let here;
  for (let i = 0; i < links.length; i++) {
    const link = links[i];
    if (link.dev !== dev || link.ino !== ino) continue;
    here ??= realpath(abs);
    if (here === null || here === realpath(link.path)) return null;
  }
  return { dev, ino, path: abs };
}

function realpath(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return null;
  }
}

function listing(dir, err, dirents) {
  try {
    if (err === null ? dirents.some((d) => d.name.includes("\uFFFD")) : vanishedDuringRead(err)) {
      return readEachEntry(dir);
    }
  } catch (cause) {
    err = cause;
  }
  if (err === null) return dirents;
  if (err?.code === "ENOENT" || err?.code === "ENOTDIR") return null;
  throw new WalkError("Io", { path: dir, cause: err });
}

const vanishedDuringRead = (err) => err?.code === "ENOENT" && err?.syscall === "lstat";

function readEachEntry(dir) {
  let typed = true;
  let items;
  try {
    items = fs.readdirSync(dir, { encoding: "buffer", withFileTypes: true });
  } catch (err) {
    if (!vanishedDuringRead(err)) throw err;
    typed = false;
    items = fs.readdirSync(dir, { encoding: "buffer" });
  }
  const out = [];
  const head = withSep(dir);
  for (const item of items) {
    const bytes = typed ? item.name : item;
    if (!isUtf8(bytes)) continue;
    const name = bytes.toString();
    let entry = item;
    if (!typed) {
      try {
        entry = fs.lstatSync(head + name);
      } catch (err) {
        if (err?.code === "ENOENT") continue;
        throw err;
      }
    }
    entry.name = name;
    out.push(entry);
  }
  return out;
}

function nothingThere(err, seen, dir, name) {
  switch (err?.code) {
    case "ENOENT":
    case "ENOTDIR":
    case "ELOOP":
    case "EINVAL":
    case "ERR_INVALID_ARG_VALUE":
      return true;
    case "ENAMETOOLONG":
      return !listed(seen, dir, name);
    default:
      return false;
  }
}

function compileUnion(patterns, opts) {
  if (patterns.length === 0) return null;
  try {
    return compileMatcher(
      patterns.map((p) => p.body),
      opts,
    );
  } catch (e) {
    if (!(e instanceof GlobError)) throw e;
    const { raw, body } = patterns[e.index ?? 0];
    let reason = e.message.replace(/^pattern \d+: /, "");
    if (raw !== body) reason += ` (in '${body}', as the walker reads it)`;
    throw new WalkError("InvalidPattern", { pattern: raw, reason, cause: e });
  }
}

const REFUSED = {
  LeadingSlash:
    "a pattern is relative to `cwd`, so it cannot start with `/`; drop the `/`, or pass that folder as `cwd`",
  DotDot:
    "a pattern is relative to `cwd`, so it cannot go up with `..`; pass the folder above as `cwd`",
  MisplacedBang: "`!` must come first in a pattern; write `\\!` for a name that starts with `!`",
};

function checkLength(raw) {
  if (raw.length <= MAX_PATTERN_LEN / 3) return;
  const len = Buffer.byteLength(raw);
  if (len <= MAX_PATTERN_LEN) return;
  let head = "";
  let shown = 0;
  for (const ch of raw) {
    if (shown++ === 64) break;
    head += ch;
  }
  const cause = new GlobError("TooLong", { len, max: MAX_PATTERN_LEN });
  throw new WalkError("InvalidPattern", { pattern: `${head}…`, reason: cause.message, cause });
}

function listed(seen, dir, name) {
  let names = seen.get(dir);
  if (names === undefined) {
    try {
      names = new Set(fs.readdirSync(dir));
    } catch {
      names = null;
    }
    seen.set(dir, names);
  }
  return names === null || names.has(name);
}

function win32Rewrites(name) {
  if (name.endsWith(".") || name.endsWith(" ") || /[:~]/.test(name)) return true;
  return /^(?:CON|PRN|AUX|NUL|COM\d|LPT\d)[ \t\n\f\r]*$/i.test(name.split(".", 1)[0]);
}

function withSep(parent) {
  const last = parent.charCodeAt(parent.length - 1);
  if (last === 0x2f) return parent;
  if (!WINDOWS) return parent + "/";
  if (last === 0x5c) return parent;
  return parent + (parent.startsWith("\\\\?\\") ? "\\" : "/");
}
