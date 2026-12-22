import { parse } from "./parse/parser.js";
import { namedPathsOf } from "./engine/segment/index.js";

export const namedPaths = (pattern) => namedPathsOf(parse(pattern).body);
