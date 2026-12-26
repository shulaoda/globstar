// Harvests the cases of the JS libraries' own test suites. Those of picomatch
// and micromatch are written for mocha. They run unchanged under a small
// stand-in for it, with the library replaced by a recorder that notes each
// pattern, path and options and answers from the real library, so cases
// built in a loop are harvested too. minimatch's `test/patterns.js` is a
// table and is read directly.

import Module from "node:module";
import { readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";

// `options` are as the suite passed them, `at` is the place in the suite, and
// `group` the name of the test.
function makeCase(pattern, path, options, at, group) {
  return { pattern, path, options: options ?? {}, at, group };
}

// Runs every `test/*.js` of `dir`. `wrap(real, record)` builds the recorder
// that the tests get as the library, and `extra` replaces other modules they
// load.
export async function harvestMocha({ dir, real, wrap, extra = {} }) {
  const testDir = join(dir, "test");
  const files = readdirSync(testDir)
    .filter((f) => f.endsWith(".js"))
    .sort()
    .map((f) => join(testDir, f));
  const cases = [];
  const skipped = { "a list of patterns": 0, "a pattern or path that is not a string": 0 };
  let current = { file: "", group: [] };

  const here = () => {
    const stack = new Error().stack.split("\n");
    for (const line of stack) {
      const m = line.match(/\((.*?):(\d+):\d+\)/) ?? line.match(/at (.*?):(\d+):\d+/);
      if (m && m[1].startsWith(testDir) && !m[1].includes("/support/")) {
        return `${relative(dir, m[1])}:${m[2]}`;
      }
    }
    return relative(dir, current.file);
  };
  const record = (pattern, path, options) => {
    if (Array.isArray(pattern)) {
      skipped["a list of patterns"]++;
      return;
    }
    if (typeof pattern !== "string" || typeof path !== "string") {
      skipped["a pattern or path that is not a string"]++;
      return;
    }
    cases.push(makeCase(pattern, path, options, here(), current.group.join(" › ")));
  };
  const recorder = wrap(real, record);

  // The part of mocha the suites use. `describe` only collects the tests, and
  // they run afterwards.
  const makeSuite = (title) => ({
    title,
    suites: [],
    tests: [],
    hooks: { before: [], beforeEach: [], after: [], afterEach: [] },
  });
  let root = makeSuite("");
  let stack = [root];
  const top = () => stack[stack.length - 1];
  const describe = (title, fn) => {
    const suite = makeSuite(title);
    top().suites.push(suite);
    stack.push(suite);
    try {
      fn.call({});
    } finally {
      stack.pop();
    }
  };
  const it = (title, fn) => top().tests.push({ title, fn });
  const noop = () => {};
  describe.skip = noop;
  describe.only = describe;
  it.skip = noop;
  it.only = it;
  const hook = (name) => (fn) => top().hooks[name].push(fn);
  const mocha = {
    describe,
    it,
    context: describe,
    specify: it,
    xdescribe: noop,
    xit: noop,
    before: hook("before"),
    beforeEach: hook("beforeEach"),
    after: hook("after"),
    afterEach: hook("afterEach"),
  };

  const SKIP = Symbol("skip");
  const ctx = {
    timeout: noop,
    slow: noop,
    retries: noop,
    skip() {
      throw SKIP;
    },
  };
  const call = async (fn) => {
    if (fn.length >= 1) {
      await Promise.race([
        new Promise((resolve) => fn.call(ctx, () => resolve())),
        new Promise((resolve) => setTimeout(resolve, 2000)),
      ]);
    } else {
      await fn.call(ctx);
    }
  };
  let failures = 0;
  const run = async (suite, chain) => {
    const path = [...chain, suite];
    for (const fn of suite.hooks.before) await call(fn).catch(() => failures++);
    for (const test of suite.tests) {
      current.group = path
        .map((s) => s.title)
        .filter(Boolean)
        .concat(test.title);
      for (const s of path)
        for (const fn of s.hooks.beforeEach) await call(fn).catch(() => failures++);
      try {
        await call(test.fn);
      } catch (e) {
        if (e !== SKIP) failures++;
      }
      for (const s of path)
        for (const fn of s.hooks.afterEach) await call(fn).catch(() => failures++);
    }
    for (const child of suite.suites) await run(child, path);
    for (const fn of suite.hooks.after) await call(fn).catch(() => failures++);
  };

  // An `assert` that never throws, so that a failed assertion does not hide
  // the calls after it.
  const lenientAssert = (() => {
    const real = Module.createRequire(import.meta.url)("node:assert");
    const lenient = (...a) => {
      try {
        real(...a);
      } catch {}
    };
    for (const k of Object.keys(real)) {
      lenient[k] =
        typeof real[k] === "function"
          ? (...a) => {
              try {
                return real[k](...a);
              } catch {}
            }
          : real[k];
    }
    return lenient;
  })();

  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    const from = parent?.filename ?? "";
    if (from.startsWith(dir)) {
      if (
        request === ".." ||
        request === "../.." ||
        request === "../index" ||
        request === "../index.js"
      ) {
        return recorder;
      }
      if (request === "assert" || request === "node:assert") return lenientAssert;
      if (request === "mocha") return mocha;
      if (request in extra) return extra[request];
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  const previous = {};
  for (const k of Object.keys(mocha)) {
    previous[k] = globalThis[k];
    globalThis[k] = mocha[k];
  }
  try {
    for (const file of files) {
      root = makeSuite("");
      stack = [root];
      current = { file, group: [] };
      try {
        Module.createRequire(file)(file);
      } catch {
        failures++;
        continue;
      }
      await run(root, []);
    }
  } finally {
    Module._load = originalLoad;
    for (const k of Object.keys(mocha)) globalThis[k] = previous[k];
  }
  return { cases, skipped, failures };
}

// `picomatch(pattern, options)` returns a matcher, and
// `picomatch.isMatch(path, pattern, options)` answers directly.
export function wrapPicomatch(real, record) {
  const recorder = (pattern, options, returnState) => {
    const matcher = real(pattern, options, returnState);
    return (input, returnObject) => {
      record(pattern, input, options);
      return matcher(input, returnObject);
    };
  };
  Object.assign(recorder, real);
  recorder.isMatch = (input, pattern, options) => {
    record(pattern, input, options);
    return real.isMatch(input, pattern, options);
  };
  return recorder;
}

// Some calls of micromatch take a list of paths, others a single one.
// `contains` matches a part of the path, so it is not recorded.
export function wrapMicromatch(real, record) {
  const each = (list, patterns, options) => {
    for (const item of [].concat(list)) record(patterns, item, options);
  };
  const recorder = (list, patterns, options) => {
    each(list, patterns, options);
    return real(list, patterns, options);
  };
  Object.assign(recorder, real);
  for (const name of ["match", "not", "some", "every"]) {
    recorder[name] = (list, patterns, options) => {
      each(list, patterns, options);
      return real[name](list, patterns, options);
    };
  }
  for (const name of ["isMatch", "any", "all"]) {
    recorder[name] = (input, patterns, options) => {
      record(patterns, input, options);
      return real[name](input, patterns, options);
    };
  }
  recorder.matcher = (pattern, options) => {
    const m = real.matcher(pattern, options);
    return (input) => {
      record(pattern, input, options);
      return m(input);
    };
  };
  return recorder;
}

// In `test/patterns.js` a string starts a section, a function changes the
// list of files, and a case is `[pattern, matches, options, files,
// tapOptions]`. `matches` is not used, since the generator asks the library
// itself.
export async function harvestMinimatch(dir) {
  const file = join(dir, "test", "patterns.js");
  const { default: patterns } = await import(pathToFileURL(file).href);
  const cases = [];
  let group = "";
  let index = 0;
  for (const entry of patterns) {
    index++;
    if (typeof entry === "function") {
      entry();
      continue;
    }
    if (typeof entry === "string") {
      group = entry;
      continue;
    }
    const [pattern, , options = {}, files, tapOptions = {}] = entry;
    if (tapOptions.skip) continue;
    for (const path of files ?? patterns.files) {
      cases.push(makeCase(pattern, path, options, `test/patterns.js#${index}`, group));
    }
  }
  return { cases, skipped: {}, failures: 0 };
}
