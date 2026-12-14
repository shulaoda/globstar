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
    if (!p.isWellFormed()) {
      throw new TypeError(
        `ignore pattern must be well-formed UTF-16, got a lone surrogate at index ${p.search(/\p{Cs}/u)}`,
      );
    }
  }
  const cwd = opt("cwd");
  if (typeof cwd !== "string") throw new TypeError(`cwd must be a string, got ${typeName(cwd)}`);
  return { cwd, dot, caseInsensitive, followSymlinks, absolute, ignore };
}

export function normalizePattern(raw) {
  if (raw.startsWith("/")) return { refused: "LeadingSlash", at: 0 };
  const segs = [];
  let at = 0;
  for (const seg of raw.split("/")) {
    if (seg === "..") {
      const name = segs.pop();
      if (name === undefined) return { refused: "AboveBase", at };
      if (/[*?[\]{}\\]/.test(name)) return { refused: "DotDotAfterWildcard", at };
    } else if (seg !== "" && seg !== ".") {
      segs.push(seg);
    }
    at += seg.length + 1;
  }
  if (segs.length === 0) return raw === "" ? { body: "" } : null;
  const trailingSlash = raw.endsWith("/") || raw.endsWith("/.") || raw.endsWith("/..");
  const body = segs.join("/") + (trailingSlash ? "/" : "");
  return { body: body.startsWith("!") ? "\\" + body : body };
}

export function splitBangs(raw) {
  let bangs = 0;
  while (bangs < raw.length && raw.charCodeAt(bangs) === 0x21) bangs++;
  const n = normalizePattern(raw.slice(bangs));
  if (n === null) return null;
  if (n.refused) return { bangs, refused: n.refused, at: bangs + n.at };
  return { bangs, body: n.body };
}
