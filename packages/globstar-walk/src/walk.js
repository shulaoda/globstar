import { isUtf8 } from "node:buffer";
import * as fs from "node:fs";
import * as path from "node:path";
import { compileMatcher, GlobError, MAX_PATTERN_LEN } from "@globstar/core";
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
          if (dirents !== null) processDirents(ctx, dirents, frame, out, descendShim);
        } catch (e) {
          failed = true;
          reject(e);
          return;
        }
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
    if (!raw.isWellFormed()) {
      throw new TypeError(
        `pattern must be well-formed UTF-16, got a lone surrogate at index ${raw.search(/\p{Cs}/u)}`,
      );
    }
    checkLength(raw);
    const split = splitBangs(raw);
    if (split === null) continue;
    if (split.refused) {
      throw new WalkError("InvalidPattern", { pattern: raw, reason: REFUSED[split.refused] });
    }
    checkLength(raw, split.body);
    (split.bangs & 1 ? negatives : positives).push({ raw, body: split.body });
  }

  for (const raw of opts.ignore) {
    checkLength(raw);
    if (raw.startsWith("!")) {
      throw new WalkError("InvalidPattern", {
        pattern: raw,
        reason: "ignore entries cannot start with `!`",
      });
    }
    const n = normalizePattern(raw);
    if (n === null) continue;
    if (n.refused) {
      throw new WalkError("InvalidPattern", { pattern: raw, reason: REFUSED[n.refused] });
    }
    checkLength(raw, n.body);
    negatives.push({ raw, body: n.body });
  }

  const matcher = compileUnion(positives, matcherOpts);
  const ignore = compileUnion(negatives, { ...matcherOpts, dot: true });
  let named = null;
  if (!opts.followSymlinks) {
    const paths = [];
    for (const { raw, body } of positives) {
      const glob = compileMatcher(body, matcherOpts);
      for (const start of glob.staticPrefixes()) {
        const folder = glob.matchDir(start).mayMatchBelow()
          ? start
          : start.slice(0, Math.max(0, start.lastIndexOf("/")));
        if (folder !== "") paths.push({ raw, body: folder.replace(/^!|[*?\\[{]/g, "\\$&") });
      }
    }
    named = compileUnion(paths, matcherOpts);
  }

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
    named,
    seedFrames: [],
    seedResults: [],
  };
  initFromPrefixes(ctx, opts.caseInsensitive ? [""] : matcher.staticPrefixes());
  return ctx;
}

function initFromPrefixes(ctx, prefixes) {
  const listings = new Map();
  const trail = [];
  for (const prefix of prefixes) {
    let frame = { absolute: ctx.cwd, relative: "", links: [] };
    if (prefix === "") {
      ctx.seedFrames.push(frame);
      continue;
    }
    const parts = prefix.split("/");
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
      const opensAnother =
        /[\u0080-\uffff]/.test(name) ||
        (WINDOWS &&
          (/[. ]$|[:~]/.test(name) ||
            /^(?:CON|PRN|AUX|NUL|COM\d|LPT\d)[ \t\n\f\r]*$/i.test(name.split(".", 1)[0])));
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

    let target = null;
    if (
      dirent.isSymbolicLink() &&
      (followSymlinks ||
        (named !== null &&
          named.matchDir(childRel).kind !== "Pruned" &&
          (ignore === null || !ignore.matchDir(childRel).matchesAllBelow())))
    ) {
      if (
        (!matcher.match(childRel) || (ignore !== null && ignore.match(childRel))) &&
        (!matcher.matchDir(childRel).mayMatchBelow() ||
          (ignore !== null && ignore.matchDir(childRel).matchesAllBelow()))
      ) {
        continue;
      }
      try {
        target = fs.statSync(absHead + name);
      } catch (cause) {
        if (!leadsNowhere(cause)) throw new WalkError("Io", { path: absHead + name, cause });
        if (followSymlinks) continue;
      }
      if (!followSymlinks && !target?.isDirectory()) target = null;
    }
    const typed = target ?? dirent;
    if (!typed.isDirectory() && !typed.isFile() && !typed.isSymbolicLink()) continue;

    const shown = followSymlinks ? typed : dirent;
    if (
      !shown.isDirectory() &&
      matcher.match(childRel) &&
      (ignore === null || !ignore.match(childRel))
    ) {
      results.push(absolute ? absHead + name : childRel);
    }
    if (!typed.isDirectory()) continue;
    if (ignore !== null && ignore.matchDir(childRel).matchesAllBelow()) continue;
    if (!matcher.matchDir(childRel).mayMatchBelow()) continue;
    const childAbs = absHead + name;
    let childLinks = links;
    if (target !== null) {
      let link;
      if (WINDOWS) {
        const canonical = realpath(childAbs);
        if (canonical === null || links.some((l) => l.canonical === canonical)) continue;
        link = { canonical };
      } else {
        const { dev, ino } = target;
        let here;
        const cycle = links.some(
          (l) =>
            l.dev === dev &&
            l.ino === ino &&
            ((here ??= realpath(childAbs)) === null || here === realpath(l.path)),
        );
        if (cycle) continue;
        link = { dev, ino, path: childAbs };
      }
      childLinks = links.concat(link);
    }
    descend.push({ absolute: childAbs, relative: childRel, links: childLinks });
  }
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
  return leadsNowhere(err) || (err?.code === "ENAMETOOLONG" && !listed(seen, dir, name));
}

function leadsNowhere(err) {
  switch (err?.code) {
    case "ENOENT":
    case "ENOTDIR":
    case "ELOOP":
    case "EINVAL":
    case "ERR_INVALID_ARG_VALUE":
      return true;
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
    const { raw, body } = patterns[e.index];
    let reason = e.message.replace(/^pattern \d+: /, "");
    if (raw !== body) reason += ` (read as '${body}')`;
    throw new WalkError("InvalidPattern", { pattern: raw, reason, cause: e });
  }
}

const REFUSED = {
  LeadingSlash: "cannot start with `/`",
  AboveBase: "cannot go above `cwd`",
  DotDotAfterWildcard: "`..` must follow a name without wildcards",
};

function checkLength(raw, text = raw) {
  if (text.length <= MAX_PATTERN_LEN / 3) return;
  const len = Buffer.byteLength(text);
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

function withSep(parent) {
  return parent.endsWith(path.sep) ? parent : parent + path.sep;
}
