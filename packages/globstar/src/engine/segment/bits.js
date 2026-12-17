import { IS_WINDOWS_SEP } from "../bytes.js";

export const wordsFor = (nBits) => Math.max(1, (nBits + 31) >>> 5);

export const bitTest = (a, i) => (a[i >>> 5] & (1 << (i & 31))) !== 0;

export function bitSet(a, i) {
  a[i >>> 5] |= 1 << (i & 31);
}

export function bitsIsZero(a) {
  for (let w = 0; w < a.length; w++) if (a[w] !== 0) return false;
  return true;
}

const byLow = (a, b) => a[0] - b[0];

export function charSet(cls, ci) {
  const bits = [0, 0, 0, 0];
  const wide = [];
  for (const { lo, hi } of cls.ranges) {
    for (let c = lo; c <= Math.min(hi, 0x7f); c++) bits[c >> 5] |= 1 << (c & 31);
    if (hi >= 0x80) wide.push([Math.max(lo, 0x80), hi]);
  }
  const has = (b) => ((bits[b >> 5] >>> (b & 31)) & 1) === 1;
  for (let b = 0x41; b <= 0x5a; b++) {
    if (ci && (has(b) || has(b | 0x20))) {
      bits[b >> 5] |= 1 << (b & 31);
      bits[(b | 0x20) >> 5] |= 1 << ((b | 0x20) & 31);
    }
  }
  if (cls.neg) for (let w = 0; w < 4; w++) bits[w] = ~bits[w];
  bits[0x2f >> 5] &= ~(1 << (0x2f & 31));
  if (IS_WINDOWS_SEP) bits[0x5c >> 5] &= ~(1 << (0x5c & 31));
  return { neg: cls.neg, bits, wide: merge(wide) };
}

export function merge(ranges) {
  ranges.sort(byLow);
  let n = 0;
  for (const range of ranges) {
    if (n > 0 && range[0] <= ranges[n - 1][1] + 1)
      ranges[n - 1][1] = Math.max(ranges[n - 1][1], range[1]);
    else ranges[n++] = range;
  }
  ranges.length = n;
  return ranges;
}

export const setHas = (set, c) => c < 0x80 && ((set.bits[c >> 5] >>> (c & 31)) & 1) === 1;

export function charHas(set, c) {
  if (c < 0x80) return setHas(set, c);
  const wide = set.wide;
  let lo = 0;
  let hi = wide.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (wide[mid][1] < c) lo = mid + 1;
    else hi = mid;
  }
  return (lo < wide.length && wide[lo][0] <= c) !== set.neg;
}

export const setWide = (set) => set.neg || set.wide.length > 0;
export const setEmpty = (set) => !setWide(set) && set.bits.every((w) => w === 0);
