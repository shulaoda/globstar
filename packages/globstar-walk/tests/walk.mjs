import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import * as net from "node:net";
import { Worker } from "node:worker_threads";
import { glob, globSync, WalkError } from "../src/index.js";

let failures = 0;
const cleanups = [];

function tmpTree(tag, files, links = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `glob-walk-js-${tag}-`));
  for (const rel of files) {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    if (rel.endsWith("/")) fs.mkdirSync(p, { recursive: true });
    else fs.writeFileSync(p, "x");
  }
  for (const [rel, target] of Object.entries(links)) {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.symlinkSync(target, p);
  }
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

const rel = (root, paths) => paths.map((p) => path.relative(root, p).replaceAll("\\", "/")).sort();

const symlinksOk = (() => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "glob-walk-js-sym-"));
  try {
    fs.symlinkSync(d, path.join(d, "probe"));
    return fs.lstatSync(path.join(d, "probe")).isSymbolicLink();
  } catch {
    return false;
  } finally {
    fs.rmSync(d, { recursive: true, force: true });
  }
})();

// A check that cannot run here returns the reason, and prints a skip.
async function check(name, fn) {
  try {
    const skipped = await fn();
    console.log(skipped ? `  skip ${name}: ${skipped}` : `  ok ${name}`);
  } catch (e) {
    failures++;
    console.error(`  FAIL ${name}: ${e.message}`);
  }
}

async function expectBoth(root, patterns, options, expected, note) {
  const want = expected.slice().sort();
  const opts = { cwd: root, ...options };
  assert.deepEqual(globSync(patterns, opts).sort(), want, `${note} (sync)`);
  assert.deepEqual((await glob(patterns, opts)).sort(), want, `${note} (async)`);
  const absolute = rel(root, globSync(patterns, { ...opts, absolute: true }));
  assert.deepEqual(absolute, want, `${note} (absolute)`);
}

async function throwsBoth(patterns, options, check, note) {
  assert.throws(() => globSync(patterns, options), check, note);
  await assert.rejects(glob(patterns, options), check, note);
}

const isIo = (e) => e instanceof WalkError && e.kind === "Io";

await check("ignore applies to seeded prefixes", async () => {
  const root = tmpTree("ignoreseed", ["src/generated/api.ts", "src/index.ts"]);
  await expectBoth(
    root,
    ["src/generated/api.ts"],
    { ignore: ["**/generated/**"] },
    [],
    "seeded file",
  );
  await expectBoth(
    root,
    ["src/generated/api.ts", "!**/generated/**"],
    {},
    [],
    "auto-split negative",
  );
  await expectBoth(root, ["src/generated/*.ts"], { ignore: ["**/generated/"] }, [], "seeded dir");
  await expectBoth(
    root,
    ["src/generated/*.ts"],
    { ignore: ["**/generated"] },
    ["src/generated/api.ts"],
    "a name alone leaves out a file of that name",
  );
  await expectBoth(root, ["src/generated/api.ts"], { ignore: ["src/**"] }, [], "ignored ancestor");
  await expectBoth(
    root,
    ["src/**/*.ts"],
    { ignore: ["**/generated/**"] },
    ["src/index.ts"],
    "control",
  );
});

await check("a broken link that is followed leads nowhere", async () => {
  if (!symlinksOk) return "no symlinks here";
  const root = tmpTree("brokenseed", [], { "links/broken.txt": "/nonexistent-target-xyz" });
  await expectBoth(root, ["links/*.txt"], {}, [], "walk path");
  await expectBoth(root, ["links/broken.txt"], {}, [], "seed path");
  const unfollowed = { followSymlinks: false };
  await expectBoth(root, ["links/*.txt"], unfollowed, ["links/broken.txt"], "not followed");
  await expectBoth(root, ["links/broken.txt"], unfollowed, [], "named");
});

await check("seed permission error throws", async () => {
  const root = tmpTree("eaccesseed", ["locked/b.txt"]);
  const locked = path.join(root, "locked");
  fs.chmodSync(locked, 0o000);
  try {
    let rootUser = true;
    try {
      fs.readdirSync(locked);
    } catch {
      rootUser = false;
    }
    if (rootUser) return "the locked folder stays readable (root, or Windows)";
    await throwsBoth(["locked/b.txt"], { cwd: root }, isIo);
  } finally {
    fs.chmodSync(locked, 0o755);
  }
});

await check("a link whose target cannot be checked", async () => {
  if (!symlinksOk) return "no symlinks here";
  const root = tmpTree("eacceslink", ["locked/a.js", "src/b.ts"], { "src/x.js": "../locked/a.js" });
  const locked = path.join(root, "locked");
  fs.chmodSync(locked, 0o000);
  try {
    let rootUser = true;
    try {
      fs.statSync(path.join(locked, "a.js"));
    } catch {
      rootUser = false;
    }
    if (rootUser) return "the locked folder stays readable (root, or Windows)";
    const atLink = (e) => isIo(e) && e.path === path.join(root, "src/x.js");
    await throwsBoth(["src/*.js"], { cwd: root }, atLink, "could be returned");
    await throwsBoth(["src/*"], { cwd: root, ignore: ["src/x.js/"] }, atLink, "could be a file");
    await expectBoth(root, ["src/*.ts"], {}, ["src/b.ts"], "could not");
    await expectBoth(
      root,
      ["src/**/*.ts"],
      { ignore: ["src/x.js/"] },
      ["src/b.ts"],
      "ignored as a folder",
    );
  } finally {
    fs.chmodSync(locked, 0o755);
  }
});

await check("patterns normalize ./ and //", async () => {
  const root = tmpTree("normalize", ["a/b/x.txt"]);
  for (const pat of ["./a/b/*.txt", "a//b/*.txt", "a/./b/*.txt", ".//a/b/*.txt"]) {
    await expectBoth(root, [pat], {}, ["a/b/x.txt"], `pattern ${pat} emits clean spelling`);
  }
  await expectBoth(root, ["."], {}, [], "bare `.` matches nothing");
});

await check("a looping link leads nowhere, in a seed as in a walk", async () => {
  if (!symlinksOk) return "no symlinks here";
  const root = tmpTree("loopseed", [], { "links/loop.txt": "loop.txt" });
  await expectBoth(root, ["links/*.txt"], {}, [], "walk path");
  await expectBoth(root, ["links/loop.txt"], {}, [], "seed path");
});

await check("undefined option values keep defaults", async () => {
  const root = tmpTree("optundef", ["real/y.txt"]);
  await expectBoth(
    root,
    ["real/*.txt"],
    { dot: undefined, ignore: undefined, caseInsensitive: undefined },
    ["real/y.txt"],
    "undefined option values keep defaults",
  );
  if (!symlinksOk) return "no symlinks here";
  fs.symlinkSync(path.join(root, "real"), path.join(root, "links"));
  await expectBoth(
    root,
    ["links/*.txt"],
    { followSymlinks: undefined },
    ["links/y.txt"],
    "followSymlinks default survives explicit undefined",
  );
});

await check("option misuse throws clear TypeErrors", async () => {
  const root = tmpTree("optmisuse", ["a.txt"]);
  await expectBoth(root, ["*.txt"], { ignore: "*.txt" }, [], "bare-string ignore accepted");
  for (const [patterns, bad] of [
    [["a.txt"], { cwd: root, ignore: 42 }],
    [["a.txt"], { cwd: root, ignore: ["ok", 5] }],
    [["a.txt"], { cwd: 42 }],
    [["a.txt"], { cwd: null }],
    [["a.txt"], { cwd: root, ignore: null }],
    [[null], { cwd: root }],
    [42, { cwd: root }],
    [new String("a.txt"), { cwd: root }],
    [["a\ud800"], { cwd: root }],
    [["\ud800/.."], { cwd: root }],
    [["a.txt"], { cwd: root, ignore: ["\udc00"] }],
    [["a.txt"], { cwd: root, ignore: ["\ud800/.."] }],
    [["a.txt"], { cwd: root, dot: "false" }],
    [["a.txt"], { cwd: root, caseInsensitive: 1 }],
    [["a.txt"], { cwd: root, followSymlinks: null }],
    [["a.txt"], { cwd: root, absolute: "yes" }],
    [["a.txt"], { cwd: root, caseSensitiveMatch: false }],
    [["a.txt"], "src"],
    [["a.txt"], [root]],
  ]) {
    await throwsBoth(patterns, bad, TypeError, JSON.stringify([patterns, bad]));
  }
  Object.prototype.dot = "yes";
  Object.prototype.cwd = "/";
  try {
    await expectBoth(root, ["*.txt"], {}, ["a.txt"], "inherited keys");
  } finally {
    delete Object.prototype.dot;
    delete Object.prototype.cwd;
  }
});

await check("a path is the text the patterns matched", async () => {
  const root = tmpTree("relative", ["a.ts", "src/b.ts", "src/sub/c.ts", "src/sub/.d.ts"]);
  for (const patterns of [
    ["**/*.ts"],
    ["src/sub/c.ts"],
    ["src/**", "!src/b.ts"],
    ["{src,x}/*/*"],
  ]) {
    const relative = globSync(patterns, { cwd: root, dot: true });
    const absolute = globSync(patterns, { cwd: root, dot: true, absolute: true });
    assert.ok(relative.length > 0, String(patterns));
    // `absolute` puts the cwd and a `/` before the same paths, in the same order.
    assert.deepEqual(
      absolute,
      relative.map((p) => root + "/" + p),
      String(patterns),
    );
  }
});

await check("any iterable is a pattern list", async () => {
  const root = tmpTree("iterable", ["a.ts", "b.js", "c.md"]);
  await expectBoth(root, new Set(["*.ts", "*.js"]), {}, ["a.ts", "b.js"], "Set");
});

await check("only the leading bangs count", async () => {
  const root = tmpTree("banglead", ["x", "y", "d/z"]);
  await expectBoth(root, ["**", "!./x"], {}, ["d/z", "y"], "!./x");
  await expectBoth(root, ["**", "!./d/**"], {}, ["x", "y"], "!./d/**");
  await expectBoth(root, ["!!x"], {}, ["x"], "!!x");
  await expectBoth(root, ["x", "!.", "!!./."], {}, ["x"], "!. !!./.");
  await expectBoth(root, ["**", "!./"], {}, [], "!./");
});

await check("a leading slash is refused", async () => {
  const root = tmpTree("leadslash", ["x.ts"]);
  const outside = root.replaceAll("\\", "/") + "/*.ts";
  const refusedAs = (p) => (e) =>
    e instanceof WalkError &&
    e.kind === "InvalidPattern" &&
    e.pattern === p &&
    e.cause === undefined &&
    e.message.includes("cannot start with `/`");
  for (const p of ["/x.ts", "//x.ts", "/", "//", "!/x.ts", "!!/x.ts"]) {
    await throwsBoth(["**", p], { cwd: root }, refusedAs(p));
  }
  if (process.platform !== "win32") await throwsBoth([outside], { cwd: root }, refusedAs(outside));
  await throwsBoth(["**"], { cwd: root, ignore: ["/x.ts"] }, refusedAs("/x.ts"));
});

await check("dot-dot is read by text", async () => {
  const root = tmpTree("dotdotread", ["secret/s.txt", "sandbox/ok.txt", "sandbox/d/in.txt"]);
  const cwd = path.join(root, "sandbox");
  await expectBoth(cwd, ["d/../*.txt"], {}, ["ok.txt"], "d/../*.txt");
  await expectBoth(cwd, ["d/e/../../ok.txt"], {}, ["ok.txt"], "d/e/../../ok.txt");
  await expectBoth(
    cwd,
    ["**", "!d/e/..", "!ok.txt/e/.."],
    {},
    ["d/in.txt"],
    "a last .. is removed like any other",
  );
  await expectBoth(cwd, ["**", "!d/e/../"], {}, ["ok.txt"], "a last / after ..");
  await expectBoth(cwd, ["*.txt", "d/.."], {}, ["ok.txt"], "d/.. is dropped");
  await expectBoth(cwd, ["**/*.txt", "!d/x/../in.txt"], {}, ["ok.txt"], "in a ! pattern");
  await expectBoth(cwd, ["{d/x/../in,ok}.txt"], {}, ["d/in.txt", "ok.txt"], "in a brace");
  const names = ["*.txt", "..x", "x..", ".../a", "\\.\\./secret/*.txt"];
  await expectBoth(cwd, names, {}, ["ok.txt"], "names with dots");
  if (symlinksOk) {
    fs.symlinkSync(path.join(root, "secret"), path.join(cwd, "link"));
    await expectBoth(cwd, ["link/../*.txt"], {}, ["ok.txt"], "a link is not followed");
  }
});

await check("dot-dot that cannot be read is refused", async () => {
  const root = tmpTree("dotdotrefused", ["ok.txt"]);
  const above = "cannot go above `cwd`";
  const wild = "`..` must follow a name without wildcards";
  const refusedAs = (p, reason) => (e) =>
    e instanceof WalkError &&
    e.kind === "InvalidPattern" &&
    e.pattern === p &&
    e.reason === reason &&
    e.cause === undefined;
  for (const [p, reason] of [
    ["..", above],
    ["../x/*.txt", above],
    ["../**/*.txt", above],
    ["d/../../x", above],
    ["./../x", above],
    ["!../x", above],
    ["*/../ok.txt", wild],
    ["**/../x", wild],
    ["{d,e}/../x", wild],
    ["d\\*/../x", wild],
  ]) {
    await throwsBoth(["*.txt", p], { cwd: root }, refusedAs(p, reason));
  }
  await throwsBoth(["*.txt"], { cwd: root, ignore: ["../x"] }, refusedAs("../x", above));
});

await check("a later bang is part of the name", async () => {
  const root = tmpTree("banglate", ["x", "!x", "!/a.js"]);
  await expectBoth(root, ["./!x"], {}, ["!x"], "./!x");
  await expectBoth(root, ["./!/a.js", "d/../!x"], {}, ["!/a.js", "!x"], "./!/a.js d/../!x");
  await expectBoth(root, ["*", "!./!x"], {}, ["x"], "!./!x");
  await expectBoth(root, ["*"], { ignore: ["./!x"] }, ["x"], "ignore ./!x");
});

await check("a pattern too long as written or as read is refused", async () => {
  const root = tmpTree("toolong", ["x"]);
  const max = 65536;
  const huge = "/[" + "a".repeat(1 << 20);
  const padded = "./".repeat(max / 2) + "x";
  const wide = "é".repeat(max / 2) + "x";
  const slash = "a".repeat(max - 1) + "/";
  for (const [written, inIgnore, len = Buffer.byteLength(written)] of [
    [huge, false],
    [padded, false],
    [wide, false],
    [huge, true],
    [slash, false, max + 2],
    [slash, true, max + 2],
  ]) {
    const patterns = inIgnore ? ["**"] : ["**", written];
    const options = { cwd: root, ignore: inIgnore ? [written] : [] };
    const start = performance.now();
    await throwsBoth(
      patterns,
      options,
      (e) =>
        e instanceof WalkError &&
        e.kind === "InvalidPattern" &&
        e.pattern === written.slice(0, 64) + "…" &&
        e.reason === `pattern too long: ${len} > ${max}` &&
        e.cause?.kind === "TooLong" &&
        e.message.length < 200,
    );
    assert.ok(performance.now() - start < 500, `${written.length} chars took too long to refuse`);
  }
  const fits = ["./".repeat(max / 2 - 1) + "x", "é".repeat(max / 2), "a".repeat(max - 3) + "/"];
  await expectBoth(root, fits, {}, ["x"], "at the limit");
  const commas = ",".repeat(40000) + "/*";
  const named = { followSymlinks: false };
  await expectBoth(root, [...fits, commas], named, ["x"], "a named path past the limit");
});

await check("an ignore entry that starts with `!` is refused", async () => {
  const root = tmpTree("bangignore", ["src/a.ts"]);
  const refused = (e) =>
    e instanceof WalkError && e.kind === "InvalidPattern" && e.pattern === "!src/**";
  for (const ignore of [["!src/**"], ["!src/**", "node_modules"]]) {
    await throwsBoth(["**"], { cwd: root, ignore }, refused);
  }
});

await check("bad cwd validated before empty-positives return", async () => {
  const missing = path.join(os.tmpdir(), "glob-walk-js-definitely-missing");
  await throwsBoth([], { cwd: missing }, isIo);
  await throwsBoth(["!x"], { cwd: missing }, isIo);
});

await check("invalid member of a pattern list is named", async () => {
  const root = tmpTree("list-bad", ["src/a.ts"]);
  await throwsBoth(
    ["src/**/*.{ts,tsx}", "lib/[abc"],
    { cwd: root },
    (e) =>
      e instanceof WalkError &&
      e.kind === "InvalidPattern" &&
      e.pattern === "lib/[abc" &&
      e.reason.includes("unterminated character class at position 4") &&
      e.cause?.kind === "UnterminatedClass",
  );
  await throwsBoth(
    ["*.rs"],
    { cwd: root, ignore: ["a/{b", "c/**"] },
    (e) => e instanceof WalkError && e.pattern === "a/{b",
  );
  const many = Array.from({ length: 5000 }, (_, i) => "{**,a}{/,b}".repeat(4) + `{**,a}/f${i}`);
  many[4321] = "lib/[abc";
  const start = performance.now();
  assert.throws(
    () => globSync(many, { cwd: root }),
    (e) => e instanceof WalkError && e.pattern === many[4321] && e.message.length < 400,
  );
  assert.ok(performance.now() - start < 500, "5,000 members took too long to fail");
});

await check("WalkError.toJSON is readable", async () => {
  const missing = path.join(os.tmpdir(), "glob-walk-js-definitely-missing");
  for (const run of [globSync, glob]) {
    let err = null;
    try {
      await run(["*"], { cwd: missing });
    } catch (e) {
      err = e;
    }
    const json = JSON.parse(JSON.stringify(err));
    assert.equal(json.name, "WalkError");
    assert.equal(json.kind, "Io");
    assert.equal(json.path, missing);
    assert.equal(typeof json.message, "string");
    assert.equal(json.cause, undefined, "raw Node cause must not leak into JSON");
  }
});

await check("walk basics hold", async () => {
  const root = tmpTree("basics", ["src/a.ts", "src/a.test.ts", ".hidden/h.ts"]);
  await expectBoth(root, ["**/*.ts", "!**/*.test.ts"], {}, ["src/a.ts"], "bang split");
  await expectBoth(
    root,
    ["**/*.ts"],
    { dot: true },
    [".hidden/h.ts", "src/a.test.ts", "src/a.ts"],
    "dot=true",
  );
  const file = path.join(root, "src", "a.ts");
  await throwsBoth(["*"], { cwd: file }, (e) => isIo(e) && e.path === file, "a file as cwd");
  if (!symlinksOk) return "no symlinks here";
  const cyc = tmpTree("cycle", ["real/x.txt"]);
  fs.symlinkSync(path.join(cyc, "real"), path.join(cyc, "real", "back"));
  await expectBoth(cyc, ["**/*.txt"], {}, ["real/back/x.txt", "real/x.txt"], "cycle terminates");
});

await check(
  "Unix odds: a device link, a link or broken link as cwd, cwd /, a mode-000 file",
  async () => {
    if (process.platform === "win32") return "Unix only";
    const root = tmpTree("unixodds", ["d/a.txt", "locked.txt"], {
      "null.txt": "/dev/null",
      dlink: "d",
      broken: "missing",
    });
    fs.chmodSync(path.join(root, "locked.txt"), 0o000);
    await expectBoth(root, ["*.txt"], {}, ["locked.txt"], "a device link is skipped");
    await expectBoth(root, ["null.txt", "locked.txt"], {}, ["locked.txt"], "seeds");
    await expectBoth(
      root,
      ["**/*.txt"],
      { ignore: ["."] },
      ["d/a.txt", "dlink/a.txt", "locked.txt"],
      "ignore .",
    );
    for (const followSymlinks of [true, false]) {
      await expectBoth(
        path.join(root, "dlink"),
        ["*.txt"],
        { followSymlinks },
        ["a.txt"],
        "a link as cwd",
      );
    }
    const broken = path.join(root, "broken");
    await throwsBoth(
      ["*"],
      { cwd: broken },
      (e) => isIo(e) && e.path === broken,
      "a broken link as cwd",
    );
    if (fs.existsSync("/etc/hosts")) {
      for (const run of [globSync, glob])
        assert.deepEqual(await run(["etc/hosts"], { cwd: "/", absolute: true }), ["/etc/hosts"]);
    }
  },
);

await check("a path over 260 characters is walked and seeded", async () => {
  const long = ["d", "e", "f"].map((c) => c.repeat(100)).join("/") + "/x.txt";
  const root = tmpTree("long", [long]);
  await expectBoth(root, ["**/*.txt"], {}, [long], "walked");
  await expectBoth(root, [long], {}, [long], "seeded");
});

await check(
  "followSymlinks: false yields a link as itself and reads one a pattern names",
  async () => {
    if (!symlinksOk) return "no symlinks here";
    const root = tmpTree("nofollow", ["real/a.txt", "real/sub/b.txt"], {
      link: "real",
      "flink.txt": "real/a.txt",
      "real/loop": ".",
      broken: "missing",
    });
    const off = { followSymlinks: false };
    for (const [patterns, want] of [
      [["**/*.txt"], ["flink.txt", "real/a.txt", "real/sub/b.txt"]],
      [["*"], ["broken", "flink.txt", "link"]],
      [["link/*.txt"], ["link/a.txt"]],
      [["link/sub/*.txt"], ["link/sub/b.txt"]],
      [["link/**/*.txt"], ["link/a.txt", "link/sub/b.txt"]],
      [["link/*"], ["link/a.txt", "link/loop"]],
      [["flink.txt", "broken"], ["flink.txt"]],
      [["**/*.md", "link/*.txt"], ["link/a.txt"]],
      [["**/*.md", "LINK/*.txt"], []],
    ]) {
      await expectBoth(root, patterns, off, want, JSON.stringify(patterns));
    }
    const folded = { ...off, caseInsensitive: true };
    await expectBoth(root, ["**/*.md", "LINK/*.txt"], folded, ["link/a.txt"], "folded");
    await expectBoth(root, ["link/*.txt"], {}, ["link/a.txt"], "followed");
  },
);

await check("followSymlinks: false reads a named link whose name holds meta bytes", async () => {
  if (!symlinksOk) return "no symlinks here";
  const root = tmpTree("nofollowmeta", ["real/a.txt"], { "!a,b]c}": "real", "[d{e": "real" });
  const patterns = ["**/*.md", "\\!a,b]c}/*.txt", "\\[d\\{e/*.txt"];
  const want = ["!a,b]c}/a.txt", "[d{e/a.txt"];
  await expectBoth(root, patterns, { followSymlinks: false }, want, "named");
});

// One member per folder on the way would hold text that grows with the
// square of the head: 8 KB of it took 800 MB that way.
await check("followSymlinks: false names the folders of a long head in little memory", async () => {
  const root = tmpTree("longhead", []);
  const lib = JSON.stringify(new URL("../src/index.js", import.meta.url).href);
  const code = `
    const { parentPort } = require("node:worker_threads");
    import(${lib}).then(({ globSync }) => {
      const found = globSync("a/".repeat(4000) + "*", { cwd: ${JSON.stringify(root)}, followSymlinks: false });
      parentPort.postMessage(found.length);
    });
  `;
  const found = await new Promise((resolve, reject) => {
    const w = new Worker(code, { eval: true, resourceLimits: { maxOldGenerationSizeMb: 64 } });
    w.once("message", resolve);
    w.once("error", reject);
  });
  assert.equal(found, 0);
});

await check("a seed with an empty, `.` or `..` segment is dropped", async () => {
  const root = tmpTree("emptyseg", ["x", "a/x", "a/y", "a/b/x", "b/x"]);
  await expectBoth(root, ["{a,/b}/x"], {}, ["a/x"], "{a,/b}/x");
  await expectBoth(root, ["{/a,/b}/x"], {}, [], "{/a,/b}/x");
  await expectBoth(root, ["{a//b,b}/x"], {}, ["a/b/x", "b/x"], "{a//b,b}/x");
  await expectBoth(root, ["{/src,x}/m.js", "a/x"], {}, ["a/x"], "no doubled seed");
  await expectBoth(root, ["{a/..,b}/x"], {}, ["b/x"], "{a/..,b}/x");
  await expectBoth(root, ["{a/.,b}/y"], {}, [], "{a/.,b}/y");
  await expectBoth(root, ["a/{b,}/y"], {}, [], "a/{b,}/y");
});

await check("seed errors follow the root walk", async () => {
  if (!symlinksOk) return "no symlinks here";
  const root = tmpTree("seederr", ["ok.txt"], { loop: "loop" });
  await expectBoth(root, ["{ok.txt,loop/x.txt}"], {}, ["ok.txt"], "looping link");
  await expectBoth(root, ["a".repeat(300) + "/*.txt"], {}, [], "name too long");
  await expectBoth(root, ["{ok.txt,a\0b/x.txt}"], {}, ["ok.txt"], "NUL");
});

await check("a seed reports a path too long to stat", async () => {
  if (process.platform === "win32") return "no such limit on Windows";
  const limit = process.platform === "darwin" ? 1024 : 4096;
  const root = tmpTree("longpath", []);
  let folder = "";
  while (Buffer.byteLength(root) + folder.length + 51 < limit - 60) folder += "d".repeat(50) + "/";
  const cwd = path.join(root, folder);
  fs.mkdirSync(cwd, { recursive: true });
  const name = "f".repeat(200) + ".txt";
  const file = folder + name;
  execFileSync("touch", [name], { cwd });
  try {
    assert.throws(() => fs.lstatSync(path.join(root, file)), { code: "ENAMETOOLONG" });
    await throwsBoth([file], { cwd: root }, isIo);
    await expectBoth(root, [folder + "*.txt"], {}, [file], "listed by its folder");
    await expectBoth(root, [folder + "g".repeat(200) + ".txt"], {}, [], "not listed");
  } finally {
    execFileSync("rm", [name], { cwd });
  }
});

await check("seeds in one folder list it once", async () => {
  const files = ["é1.txt", "é2.txt", "é3.txt", "é4.txt"].map((n) => "d/" + n);
  const root = tmpTree("seedlist", files);
  const fsMod = (await import("node:fs")).default;
  const real = fsMod.readdirSync;
  let lists = 0;
  try {
    fsMod.readdirSync = (dir, ...rest) => {
      if (path.resolve(dir) === path.join(root, "d")) lists++;
      return real(dir, ...rest);
    };
    syncBuiltinESMExports();
    await expectBoth(root, files, {}, files, "non-ASCII seeds");
  } finally {
    fsMod.readdirSync = real;
    syncBuiltinESMExports();
  }
  assert.equal(lists, 3, "one listing per walk");
});

await check("seeds come in byte order and stat each folder once", async () => {
  const files = ["d/sub/a.txt", "d/xx/ccc.txt", "d/sub/bbbb.txt"];
  const root = tmpTree("seedorder", files);
  const fsMod = (await import("node:fs")).default;
  const real = fsMod.lstatSync;
  const stats = [];
  try {
    fsMod.lstatSync = (p, ...rest) => (stats.push(path.relative(root, p)), real(p, ...rest));
    syncBuiltinESMExports();
    assert.deepEqual(globSync(files, { cwd: root }), [
      "d/sub/a.txt",
      "d/sub/bbbb.txt",
      "d/xx/ccc.txt",
    ]);
  } finally {
    fsMod.lstatSync = real;
    syncBuiltinESMExports();
  }
  assert.equal(stats.length, 6, `d, d/sub and d/xx once each, then the files: ${stats.join()}`);
});

await check("a brace branch that ends in / selects no file", async () => {
  const root = tmpTree("dironly", ["a/x.txt", "b/c/y.txt"]);
  await expectBoth(root, ["{a/,b/c/}", "*"], {}, [], "folders only");
  await expectBoth(root, ["a/*.txt", "{a/,b/}"], {}, ["a/x.txt"], "beside a file pattern");
  await throwsBoth(
    ["{a/"],
    { cwd: root },
    (e) => e instanceof WalkError && e.kind === "InvalidPattern",
  );
  await throwsBoth(["{a/,b/}"], { cwd: path.join(root, "missing") }, isIo);
});

await check("a seed through a symlink knows its cycle", async () => {
  if (!symlinksOk) return "no symlinks here";
  const root = tmpTree("seedcycle", ["a/x.txt"], { "a/link": "." });
  for (const [seeded, rootWalk] of [
    ["a/link/**/*.txt", "*/link/**/*.txt"],
    ["a/link/link/**/*.txt", "*/link/link/**/*.txt"],
    ["a/link/link/x.txt", "*/link/link/x.txt"],
  ]) {
    const want = globSync([rootWalk], { cwd: root });
    await expectBoth(root, [seeded], {}, want, seeded);
  }
  await expectBoth(root, ["a/link/**/*.txt"], {}, ["a/link/x.txt"], "one level");
});

await check("cycles are found by the on-disk spelling", async () => {
  if (!symlinksOk) return "no symlinks here";
  const probe = tmpTree("caseprobe", ["X"]);
  if (!fs.existsSync(path.join(probe, "x"))) return "a case-sensitive filesystem";
  const root = tmpTree("casecycle", ["a/x.txt"], { "a/up1": "../A", "a/up2": "../a" });
  await expectBoth(root, ["**/*.txt"], {}, ["a/up1/x.txt", "a/up2/x.txt", "a/x.txt"], "3 paths");
});

await check("a trailing `.` is removed", async () => {
  const root = tmpTree("trailingdot", ["x.txt", "d/y.txt", "d/e/z.txt"]);
  const all = ["d/e/z.txt", "d/y.txt", "x.txt"];
  await expectBoth(root, ["*/."], {}, ["x.txt"], "*/.");
  await expectBoth(root, ["**/."], {}, all, "**/.");
  await expectBoth(root, ["**"], { ignore: ["*/."] }, ["d/e/z.txt", "d/y.txt"], "ignore */.");
  await expectBoth(root, ["**"], { ignore: ["d/e/."] }, all, "ignore d/e/.");
  await expectBoth(root, ["**"], { ignore: ["d/./"] }, ["x.txt"], "ignore d/./");
});

await check("cwd resolves `..` as text", async () => {
  if (!symlinksOk) return "no symlinks here";
  const root = tmpTree("cwddotdot", ["top.txt", "real/inner/in.txt", "real/r.txt"], {
    jump: "real/inner",
  });
  for (const run of [globSync, glob]) {
    const out = await run(["*.txt"], { cwd: path.join(root, "jump", ".."), absolute: true });
    assert.deepEqual(rel(root, out), ["top.txt"]);
    assert.ok(!out[0].includes(".."), out[0]);
  }
});

await check("an empty cwd is the current folder", async () => {
  const root = tmpTree("emptycwd", ["here.txt"]);
  const before = process.cwd();
  process.chdir(root);
  try {
    for (const run of [globSync, glob]) {
      const out = await run(["*.txt"], { cwd: "", absolute: true });
      assert.deepEqual(rel(process.cwd(), out), ["here.txt"]);
    }
  } finally {
    process.chdir(before);
  }
});

await check("a relative cwd with the current folder gone is an Io error", async () => {
  if (process.platform === "win32") return "Windows keeps an open cwd";
  const root = tmpTree("cwdgone", []);
  const before = process.cwd();
  process.chdir(root);
  fs.rmdirSync(root);
  try {
    for (const cwd of [".", ""]) {
      const gone = (e) => isIo(e) && e.path === cwd && e.cause?.code === "ENOENT";
      await throwsBoth(["*"], { cwd }, gone, JSON.stringify(cwd));
    }
  } finally {
    process.chdir(before);
  }
});

await check("an error names the pattern as written", async () => {
  await throwsBoth(
    ["src/**", "!src/[z-a]"],
    undefined,
    (e) =>
      e instanceof WalkError &&
      e.pattern === "!src/[z-a]" &&
      e.reason.includes("position 5") &&
      e.reason.includes("'src/[z-a]'"),
  );
  await throwsBoth(
    ["src/[z-a]"],
    undefined,
    (e) => e instanceof WalkError && !e.reason.includes("read as"),
  );
});

await check("a subtree the ignore covers is not read", async () => {
  const root = tmpTree("ignoreprune", ["src/a.js", "node_modules/p/f.js"]);
  const locked = path.join(root, "node_modules");
  fs.chmodSync(locked, 0o000);
  let readable = true;
  try {
    fs.readdirSync(locked);
  } catch {
    readable = false;
  }
  try {
    if (readable) return "the locked folder stays readable (root, or Windows)";
    const opts = { ignore: ["**/node_modules/**/*"] };
    await expectBoth(root, ["**/*.js"], opts, ["src/a.js"], "pruned");
  } finally {
    fs.chmodSync(locked, 0o755);
  }
});

await check("a name that is not UTF-8 is skipped", async () => {
  const root = tmpTree("nonutf8", ["src/ok.txt"]);
  const bad = Buffer.concat([Buffer.from(root + "/caf"), Buffer.from([0xe9])]);
  try {
    fs.mkdirSync(bad);
    fs.writeFileSync(Buffer.concat([bad, Buffer.from("/inner.txt")]), "x");
  } catch (e) {
    if (process.platform === "linux") throw e;
    return "the filesystem takes no such name";
  }
  await expectBoth(root, ["**/*.txt"], {}, ["src/ok.txt"], "**/*.txt");
  await expectBoth(root, ["*/*.txt"], {}, ["src/ok.txt"], "*/*.txt");
});

await check("a name that is not UTF-8 is not read under the name of another entry", async () => {
  const files = ["out/secret.txt", "src/ok.txt", "src/real\uFFFD.txt", "src/d\uFFFD/in.txt"];
  const root = tmpTree("nonutf8-twin", files);
  const base = path.join(root, "src");
  const kept = ["d\uFFFD/in.txt", "ok.txt", "real\uFFFD.txt"];
  await expectBoth(base, ["**/*.txt"], {}, kept, "names that hold U+FFFD");
  const named = (name, rest = "") =>
    Buffer.concat([Buffer.from(`${base}/${name}`), Buffer.from([0xff]), Buffer.from(rest)]);
  try {
    fs.mkdirSync(named("x"));
    fs.writeFileSync(named("x", "/in.txt"), "x");
    fs.writeFileSync(named("k", ".txt"), "x");
  } catch (e) {
    if (process.platform === "linux") throw e;
    return "the filesystem takes no such name";
  }
  fs.symlinkSync(path.join(root, "out"), path.join(base, "x\uFFFD"));
  fs.symlinkSync(path.join(root, "out/secret.txt"), path.join(base, "k\uFFFD.txt"));
  const unfollowed = [...kept, "k\uFFFD.txt"].sort();
  await expectBoth(base, ["**/*.txt"], { followSymlinks: false }, unfollowed, "links kept");
  const linked = [...unfollowed, "x\uFFFD/secret.txt"].sort();
  await expectBoth(base, ["**/*.txt"], { followSymlinks: true }, linked, "links followed");
});

await check("an entry that vanishes during a typed read is skipped", async () => {
  const root = tmpTree("vanish", ["src/a.ts", "src/b.ts"]);
  const vanished = () =>
    Object.assign(new Error("ENOENT: no such file or directory, lstat"), {
      code: "ENOENT",
      syscall: "lstat",
    });
  const fsMod = (await import("node:fs")).default;
  const real = { readdirSync: fsMod.readdirSync, readdir: fsMod.readdir };
  try {
    fsMod.readdirSync = (dir, opts) => {
      if (opts?.withFileTypes) throw vanished();
      return real.readdirSync(dir, opts);
    };
    fsMod.readdir = (dir, opts, cb) => {
      if (opts?.withFileTypes) process.nextTick(cb, vanished());
      else real.readdir(dir, opts, cb);
    };
    syncBuiltinESMExports();
    await expectBoth(root, ["**/*.ts"], {}, ["src/a.ts", "src/b.ts"], "fallback");
  } finally {
    fsMod.readdirSync = real.readdirSync;
    fsMod.readdir = real.readdir;
    syncBuiltinESMExports();
  }
});

await check("a folder gone before its read is left out", async () => {
  const fsMod = (await import("node:fs")).default;
  const real = { readdirSync: fsMod.readdirSync, readdir: fsMod.readdir };
  let root;
  const vanish = (dir) => {
    if (dir !== root) return;
    fs.rmSync(path.join(root, "b"), { recursive: true });
    fs.rmSync(path.join(root, "d"), { recursive: true });
    fs.writeFileSync(path.join(root, "d"), "now a file");
  };
  try {
    fsMod.readdirSync = (dir, opts) => {
      const names = real.readdirSync(dir, opts);
      vanish(dir);
      return names;
    };
    fsMod.readdir = (dir, opts, cb) =>
      real.readdir(dir, opts, (err, names) => {
        vanish(dir);
        cb(err, names);
      });
    syncBuiltinESMExports();
    for (const walk of [globSync, glob]) {
      root = tmpTree("gone", ["a/1.txt", "b/2.txt", "b/c/3.txt", "d/4.txt"]);
      assert.deepEqual(await walk("**/*.txt", { cwd: root }), ["a/1.txt"], walk.name);
    }
  } finally {
    fsMod.readdirSync = real.readdirSync;
    fsMod.readdir = real.readdir;
    syncBuiltinESMExports();
  }
});

await check("a folder that can be listed but not entered gives its names", async () => {
  if (process.platform === "win32" || process.getuid?.() === 0)
    return "chmod locks no folder (root, or Windows)";
  const root = tmpTree("list-only", ["d/x.txt", "d/a\uFFFD.txt"]);
  const d = path.join(root, "d");
  fs.chmodSync(d, 0o644);
  try {
    for (const pattern of ["d/*.txt", "**/*.txt"]) {
      await expectBoth(root, pattern, {}, ["d/a\uFFFD.txt", "d/x.txt"], pattern);
    }
  } finally {
    fs.chmodSync(d, 0o755);
  }
});

await check("a folder read that fails mid-walk is an Io error", async () => {
  if (process.platform === "win32" || process.getuid?.() === 0)
    return "chmod locks no folder (root, or Windows)";
  const root = tmpTree("eacces-mid", ["a/1.txt", "m/locked/x.txt", "z/2.txt"]);
  const locked = path.join(root, "m", "locked");
  fs.chmodSync(locked, 0o000);
  try {
    const failed = (e) => isIo(e) && e.path === locked && e.cause?.code === "EACCES";
    await throwsBoth("**/*.txt", { cwd: root }, failed, "**/*.txt");
  } finally {
    fs.chmodSync(locked, 0o755);
  }
});

await check("a folder's mode decides what is listed and what is opened", async () => {
  if (process.platform === "win32" || process.getuid?.() === 0)
    return "chmod locks no folder (root, or Windows)";
  const root = tmpTree("modes", ["d/x.txt", "d/sub/y.txt"]);
  const d = path.join(root, "d");
  const rows = [
    ["111", ".", "**/*.txt", "", "d"],
    ["111", ".", "d/x.txt", "d/x.txt", ""],
    ["111", ".", "d/sub/y.txt", "d/sub/y.txt", ""],
    ["644", ".", "d/*.txt", "d/x.txt", ""],
    ["644", ".", "d/x.txt", "", "d/x.txt"],
    ["644", ".", "**/*.txt", "d/x.txt", "d/sub"],
    ["000", "d", "**/*.txt", "", "d"],
    ["000", "d", "x.txt", "", "d/x.txt"],
  ];
  for (const [mode, base, pattern, files, error] of rows) {
    const note = `${mode} ${base} ${pattern}`;
    const cwd = path.join(root, base);
    fs.chmodSync(d, parseInt(mode, 8));
    try {
      if (error === "") await expectBoth(cwd, pattern, {}, files.split(" "), note);
      else {
        const at = path.join(root, error);
        const failed = (e) => isIo(e) && e.path === at && e.cause?.code === "EACCES";
        await throwsBoth(pattern, { cwd }, failed, note);
      }
    } finally {
      fs.chmodSync(d, 0o755);
    }
  }
});

await check("a seed under a folder the ignore set covers is not read", async () => {
  if (process.platform === "win32" || process.getuid?.() === 0)
    return "chmod locks no folder (root, or Windows)";
  const root = tmpTree("covered-seed", ["node_modules/p/i.js", "a.js"]);
  const locked = path.join(root, "node_modules");
  fs.chmodSync(locked, 0o000);
  try {
    const opts = { ignore: ["**/node_modules/**"] };
    for (const pattern of [
      "node_modules/**/*.js",
      "[n]ode_modules/**/*.js",
      "{node_modules,zz}/**/*.js",
    ]) {
      await expectBoth(root, pattern, opts, [], pattern);
    }
  } finally {
    fs.chmodSync(locked, 0o755);
  }
});

await check("an ignore pattern leaves out files only", async () => {
  const all = [
    "dist/out.js",
    "dist/sub/x.js",
    "lib/dist",
    "src/test-utils.ts",
    "src/tests/a.ts",
    "src/tests/test-x.ts",
    "pkg/a.ts/inner.js",
    "a.ts",
  ];
  const root = tmpTree("ignorefiles", all);
  for (const [entry, gone] of [
    ["**/dist", ["lib/dist"]],
    ["dist/*", ["dist/out.js"]],
    ["dist/**", ["dist/out.js", "dist/sub/x.js"]],
    ["dist/", ["dist/out.js", "dist/sub/x.js"]],
    ["**/test*", ["src/test-utils.ts", "src/tests/test-x.ts"]],
    ["**/a.ts", ["a.ts", "src/tests/a.ts"]],
  ]) {
    const kept = all.filter((p) => !gone.includes(p));
    await expectBoth(root, ["**"], { ignore: [entry] }, kept, `ignore ${String(entry)}`);
  }
  await expectBoth(root, ["dist/out.js"], { ignore: ["dist"] }, ["dist/out.js"], "ignore dist");
  if (symlinksOk) {
    fs.symlinkSync(path.join(root, "dist"), path.join(root, "ln"));
    const opts = (entry) => ({ followSymlinks: false, ignore: [entry] });
    await expectBoth(root, ["*"], opts("ln/**"), ["a.ts", "ln"], "an unread link, ln/**");
    await expectBoth(root, ["*"], opts("ln"), ["a.ts"], "an unread link, ln");
  }
});

await check("a pattern that ends in / stands for the files below", async () => {
  const root = tmpTree("folders", [
    "node_modules/p/i.js",
    "src/a.js",
    "src/node_modules/q.js",
    "build",
    "dist/x.js",
  ]);
  for (const [patterns, ignore, want] of [
    ["**/*.js", ["node_modules/"], ["dist/x.js", "src/a.js", "src/node_modules/q.js"]],
    ["**/*.js", ["**/node_modules/"], ["dist/x.js", "src/a.js"]],
    ["*", ["build/"], ["build"]],
    [["**/*.js", "!dist/"], [], ["node_modules/p/i.js", "src/a.js", "src/node_modules/q.js"]],
    ["node_modules/p/*.js", ["node_modules/"], []],
    ["src/", [], ["src/a.js", "src/node_modules/q.js"]],
    ["src/", ["**/node_modules/"], ["src/a.js"]],
    ["*/", ["node_modules/", "src/"], ["dist/x.js"]],
    ["./", ["**/*.js"], ["build"]],
  ]) {
    await expectBoth(root, patterns, { ignore }, want, String(patterns));
  }
});

await check("an ignore that ends in /** prunes the folder under either dot", async () => {
  const root = tmpTree("prunestar", [
    "node_modules/p/i.js",
    "node_modules/.cache/x",
    "src/a.js",
    "src/.env",
  ]);
  const patterns = ["**/*.js", "**/.env", "node_modules/.cache/x"];
  for (const dot of [true, false]) {
    const opts = { dot, ignore: ["**/node_modules/**"] };
    await expectBoth(root, patterns, opts, ["src/.env", "src/a.js"], `dot ${dot}`);
  }
});

await check("an ignore pattern matches dot-led names under either dot", async () => {
  const root = tmpTree("ignoredot", [".github/ci.yml", "src/b.yml", ".env", "a.js"]);
  const named = [".github/*.yml", "src/*.yml", ".env", "a.js"];
  for (const dot of [true, false]) {
    for (const [patterns, ignore, want] of [
      [named, ["**/*.yml"], [".env", "a.js"]],
      [[...named, "!**/*.yml"], [], [".env", "a.js"]],
      [named, ["*.env"], [".github/ci.yml", "a.js", "src/b.yml"]],
      [named, ["src/*"], [".env", ".github/ci.yml", "a.js"]],
    ]) {
      await expectBoth(
        root,
        patterns,
        { dot, ignore },
        want,
        JSON.stringify({ patterns, ignore, dot }),
      );
    }
  }
});

await check("FIFOs and sockets are no files", async () => {
  if (process.platform === "win32" || !symlinksOk) return "no FIFOs or sockets here";
  const root = tmpTree("special", ["a.txt"]);
  execFileSync("mkfifo", [path.join(root, "fifo")]);
  const server = net.createServer().listen(path.join(root, "sock"));
  await once(server, "listening");
  fs.symlinkSync("fifo", path.join(root, "to-fifo"));
  fs.symlinkSync("a.txt", path.join(root, "to-a"));
  fs.symlinkSync("missing", path.join(root, "dangling"));
  try {
    for (const [pattern, want] of [
      ["*", ["a.txt", "to-a"]],
      ["fifo", []],
      ["sock", []],
      ["to-fifo", []],
    ]) {
      await expectBoth(root, pattern, {}, want, pattern);
    }
  } finally {
    server.close();
  }
});

await check("a lone bang is an empty pattern, named as written", async () => {
  const root = tmpTree("lone-bang", ["a.js"]);
  for (const lone of ["!", "!!"]) {
    await throwsBoth(
      ["**", lone],
      { cwd: root },
      (e) =>
        e instanceof WalkError &&
        e.kind === "InvalidPattern" &&
        e.pattern === lone &&
        e.cause?.kind === "Empty",
    );
  }
});

await check("a seed finds a name only as listed", async () => {
  const nfd = "e\u0301";
  let root;
  try {
    root = tmpTree("nfd", [`${nfd}.txt`, `${nfd}/a.ts`]);
  } catch {
    return "the filesystem takes no such name";
  }
  if (!fs.readdirSync(root).includes(`${nfd}.txt`)) return "the filesystem renames NFD names";
  for (const [pattern, want] of [
    ["\u00e9.txt", []],
    ["\u00e9/*.ts", []],
    [`${nfd}.txt`, [`${nfd}.txt`]],
    [`${nfd}/*.ts`, [`${nfd}/a.ts`]],
  ]) {
    await expectBoth(root, pattern, {}, want, pattern);
  }
});

await check("a drive-root or verbatim cwd gives paths Win32 opens", async () => {
  if (process.platform !== "win32") return "Windows only";
  const root = fs.realpathSync.native(tmpTree("win-join", ["src/a.ts"]));
  const drive = path.parse(root).root;
  const below = path.relative(drive, root).split(path.sep).join("/");
  for (const out of [
    globSync(`${below}/src/*.ts`, { cwd: drive, absolute: true }),
    await glob(`${below}/src/*.ts`, { cwd: drive, absolute: true }),
  ]) {
    assert.equal(out.length, 1);
    assert.ok(!out[0].includes("\\/"), out[0]);
    fs.statSync(out[0]);
  }
  const unc = `\\\\localhost\\${drive[0]}$\\${path.relative(drive, root)}`;
  for (const pattern of ["src/*.ts", "**/*.ts"]) {
    const [only, ...rest] = globSync(pattern, { cwd: "\\\\?\\" + root, absolute: true });
    assert.equal(rest.length, 0);
    assert.ok(only.startsWith("\\\\?\\") && !only.includes("/"), only);
    if (!fs.existsSync(unc)) continue;
    for (const out of [
      globSync(pattern, { cwd: unc, absolute: true }),
      await glob(pattern, { cwd: unc, absolute: true }),
    ]) {
      assert.equal(out.length, 1);
      assert.ok(out[0].startsWith("\\\\localhost\\"), out[0]);
      fs.statSync(out[0]);
    }
  }
});

await check("a name with a lone surrogate is skipped", async () => {
  if (process.platform !== "win32") return "Windows only";
  const root = tmpTree("win-surrogate", ["ok.txt"]);
  const make = `New-Item -ItemType File -Path (Join-Path '${root}' ('k' + [char]0xD800 + '.txt'))`;
  execFileSync("powershell", ["-NoProfile", "-Command", make]);
  if (fs.readdirSync(root).length !== 2) return "the name was not made";
  await expectBoth(root, ["*.txt"], {}, ["ok.txt"], "*.txt");
  await expectBoth(root, ["**"], {}, ["ok.txt"], "**");
});

await check(
  "a literal head is reached by its spelling, as the filesystem resolves it",
  async () => {
    const root = tmpTree("case", ["SRC/a.rs", ".git/config", "café/b.txt", "backup~1/c.txt"]);
    const folds = fs.existsSync(path.join(root, "src"));
    const on = (yes, paths) => (yes ? paths : []);
    const git = { ignore: ["**/.git/**"] };
    const ci = { caseInsensitive: true };
    for (const [pattern, options, want] of [
      ["src/*.rs", ci, on(folds, ["src/a.rs"])],
      ["src/*.rs", {}, on(folds, ["src/a.rs"])],
      ["{src,SRC}/*.rs", {}, ["SRC/a.rs", ...on(folds, ["src/a.rs"])]],
      ["[s]rc/*.rs", ci, ["SRC/a.rs"]],
      [".GIT/config", git, on(folds, [".GIT/config"])],
      [".GIT/config", { ...git, ...ci }, []],
      ["CAFé/*", ci, []],
      ["Backup~1/*", ci, on(folds && process.platform !== "win32", ["Backup~1/c.txt"])],
    ]) {
      const note = JSON.stringify([pattern, options]);
      await expectBoth(root, pattern, { dot: true, ...options }, want, note);
    }
  },
);

await check("a junction is a link: followed or not, its cycle caught", async () => {
  if (process.platform !== "win32") return "Windows only";
  const root = tmpTree("junction", ["a/x.txt"]);
  fs.symlinkSync(root, path.join(root, "a", "up"), "junction");
  await expectBoth(root, ["**/*.txt"], {}, ["a/up/a/x.txt", "a/x.txt"], "followed");
  await expectBoth(root, ["**/*.txt"], { followSymlinks: false }, ["a/x.txt"], "not followed");
  const seeds = ["a/up/a/up/a/x.txt", "a/up/a/x.txt"];
  await expectBoth(root, seeds, {}, ["a/up/a/x.txt"], "seeds");
});

await check("seeds reach what a root walk lists", async () => {
  if (process.platform !== "win32") return "Windows only";
  const root = tmpTree("win-seeds", ["src/a.ts", "src/sub/b.ts", "secret-keys/key.pem"]);
  for (const patterns of [
    ["**/b.ts"],
    ["src/sub/*.ts"],
    ["src/sub/b.ts"],
    ["src\\\\sub/*.ts", "src/sub/*.ts"],
  ]) {
    const out = globSync(patterns, { cwd: root, absolute: true });
    assert.deepEqual(out, [root + "/src/sub/b.ts"], patterns);
    await expectBoth(root, patterns, {}, ["src/sub/b.ts"], String(patterns));
  }
  fs.writeFileSync(path.join(root, "src", "a.ts:s"), "");
  const drive = root.replaceAll("\\", "/") + "/src/*.ts";
  for (const patterns of [
    [drive],
    ["src./*.ts"],
    ["src /*.ts"],
    ["src/a.ts."],
    ["nul"],
    ["con.txt"],
    ["secret-keys./*.pem"],
    ["src/a.ts:s"],
    ["src/nul/a.ts"],
  ]) {
    await expectBoth(root, patterns, { ignore: ["secret-keys/"] }, [], String(patterns));
  }
});

await check("a folder whose ACL denies listing is an Io error, a name in it opens", async () => {
  if (process.platform !== "win32") return "Windows only";
  const root = tmpTree("deny", ["d/x.txt"]);
  const d = path.join(root, "d");
  execFileSync("icacls", [d, "/deny", "*S-1-1-0:(RD)"]);
  try {
    let denied = false;
    try {
      fs.readdirSync(d);
    } catch {
      denied = true;
    }
    if (!denied) return "the ACL leaves the folder readable";
    const failed = (e) => isIo(e) && path.resolve(e.path) === d;
    await throwsBoth("**/*.txt", { cwd: root }, failed, "**/*.txt");
    await expectBoth(root, "d/x.txt", {}, ["d/x.txt"], "seed");
  } finally {
    execFileSync("icacls", [d, "/remove:d", "*S-1-1-0"]);
  }
});

await check("an 8.3 short name reaches nothing, ignored or not", async () => {
  if (process.platform !== "win32") return "Windows only";
  const root = tmpTree("win-short", ["secret-keys/key.pem"]);
  if (!fs.existsSync(path.join(root, "SECRET~1"))) return "this disk makes no 8.3 names";
  for (const ignore of [["secret-keys/"], []]) {
    await expectBoth(root, ["SECRET~1/*.pem"], { ignore }, [], `ignore ${ignore.join()}`);
  }
});

for (const fn of cleanups) fn();

if (failures > 0) {
  console.error(`✗ ${failures} walker test group(s) failed`);
  process.exit(1);
}
console.log("✓ JS walker integration tests");
