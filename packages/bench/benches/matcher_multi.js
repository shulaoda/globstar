import pico from "picomatch";
import { Minimatch } from "minimatch";
import micro from "micromatch";
import { compileMatcher, globstar } from "@globstar/core";
import { PATTERN_SETS, fresh, matcherBench } from "./shared.js";

const DOT = { dot: true };

await matcherBench(
  "Pattern set",
  PATTERN_SETS,
  [
    ["globstar", (patterns) => globstar(patterns), (m, s) => m(s)],
    ["picomatch", (patterns) => pico(patterns, DOT), (m, s) => m(s)],
    // minimatch has no set API: one matcher per member, tried in order
    // until one matches, as picomatch's list form does.
    [
      "minimatch",
      (patterns) => patterns.map((p) => new Minimatch(p, DOT)),
      (ms, s) => {
        for (let i = 0; i < ms.length; i++) if (ms[i].match(s)) return true;
        return false;
      },
    ],
    ["micromatch", (patterns) => micro.matcher(patterns, DOT), (m, s) => m(s)],
  ],
  fresh,
  ["globstar", (patterns) => compileMatcher(patterns), (m, s) => m.matchDir(s)],
);
