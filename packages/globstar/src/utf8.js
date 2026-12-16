const ENCODER = new TextEncoder();
const DECODER = new TextDecoder();

const CHUNK = 4096;

export function utf8Length(str, s = 0, t = str.length) {
  let n = t - s;
  for (let i = s; i < t; i++) {
    const c = str.charCodeAt(i);
    if (c < 0x80) continue;
    if (c < 0x800) n += 1;
    else if ((c & 0xfc00) === 0xd800 && i + 1 < t && (str.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      n += 2;
      i++;
    } else n += 2;
  }
  return n;
}

function latin1(bytes) {
  const n = bytes.length;
  if (n <= CHUNK) return n === 0 ? "" : String.fromCharCode.apply(null, bytes);
  let out = "";
  for (let i = 0; i < n; i += CHUNK) {
    out += String.fromCharCode.apply(null, bytes.slice(i, i + CHUNK));
  }
  return out;
}

export function utf8Latin1(input) {
  const n = input.length;
  for (let i = 0; i < n; i++) {
    if (input.charCodeAt(i) > 0x7f) {
      return typeof Buffer !== "undefined"
        ? Buffer.from(input, "utf8").toString("latin1")
        : latin1(ENCODER.encode(input));
    }
  }
  return input;
}

export function isAscii(str, s, t) {
  for (let i = s; i < t; i++) if (str.charCodeAt(i) > 0x7f) return false;
  return true;
}

export function fromUtf8Latin1(str) {
  return isAscii(str, 0, str.length)
    ? str
    : DECODER.decode(Uint8Array.from(str, (c) => c.charCodeAt(0)));
}

export const utf16Index = (str, at) => fromUtf8Latin1(str.slice(0, at)).length;

export const charLength = (b) => (b < 0x80 ? 1 : b < 0xc0 ? 0 : b < 0xe0 ? 2 : b < 0xf0 ? 3 : 4);

export function codePoint(str, i, n) {
  if (n === 1) return str.charCodeAt(i);
  let c = str.charCodeAt(i) & (0xff >> (n + 1));
  for (let k = 1; k < n; k++) c = (c << 6) | (str.charCodeAt(i + k) & 0x3f);
  return c;
}
