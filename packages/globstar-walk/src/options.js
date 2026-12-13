const DEFAULTS = {
  cwd: ".",
  dot: false,
  caseInsensitive: false,
  followSymlinks: true,
  absolute: false,
  ignore: [],
};

export const typeName = (v) => (v === null ? "null" : typeof v);

export function normalizeOptions(input) {
  input ??= {};
  if (typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError(
      `options must be an object, got ${Array.isArray(input) ? "an array" : typeof input}`,
    );
  }
  for (const key of Object.keys(input)) {
    if (!Object.hasOwn(DEFAULTS, key)) throw new TypeError(`unknown option "${key}"`);
  }
  const opt = (key) =>
    Object.hasOwn(input, key) && input[key] !== undefined ? input[key] : DEFAULTS[key];
  const flag = (key) => {
    const v = opt(key);
    if (typeof v !== "boolean") throw new TypeError(`${key} must be a boolean, got ${typeName(v)}`);
    return v;
  };
  const dot = flag("dot");
  const caseInsensitive = flag("caseInsensitive");
  const followSymlinks = flag("followSymlinks");
  const absolute = flag("absolute");
  const given = opt("ignore");
  const ignore = typeof given === "string" ? [given] : given;
  if (!Array.isArray(ignore)) {
    throw new TypeError(`ignore must be a string or an array of strings, got ${typeName(given)}`);
  }
  for (const p of ignore) {
    if (typeof p !== "string") {
      throw new TypeError(`ignore pattern must be a string, got ${typeName(p)}`);
    }
  }
  const cwd = opt("cwd");
  if (typeof cwd !== "string") throw new TypeError(`cwd must be a string, got ${typeName(cwd)}`);
  return { cwd, dot, caseInsensitive, followSymlinks, absolute, ignore };
}

export function normalizePattern(raw) {
  let i = 0;
  while (i < raw.length && raw.charCodeAt(i) === 0x2f) i++;
  const s = raw.slice(i);
  const trailingSlash = s.endsWith("/") || s.endsWith("/.");
  const segs = s.split("/").filter((seg) => seg !== "" && seg !== ".");
  if (segs.length === 0) return raw === "" ? "" : null;
  return segs.join("/") + (trailingSlash ? "/" : "");
}

export function splitBangs(raw) {
  let rest = normalizePattern(raw);
  if (rest === null) return null;
  let bangs = 0;
  for (;;) {
    let run = 0;
    while (run < rest.length && rest.charCodeAt(run) === 0x21) run++;
    if (run === 0) return { bangs, body: rest };
    bangs += run;
    rest = rest.slice(run);
    if (rest === "") return { bangs, body: "" };
    const left = rest.startsWith(".") ? rest.slice(1) : rest;
    if (left === "" || left.startsWith("/")) {
      rest = left.slice(1);
      if (rest === "") return null;
    }
  }
}
