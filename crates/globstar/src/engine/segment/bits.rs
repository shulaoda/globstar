use crate::parse::ast::CharClass;

pub(super) trait Bits: Clone + PartialEq + std::fmt::Debug {
    fn zero(words: usize) -> Self;
    fn words(n_bits: usize) -> usize;
    fn set(&mut self, i: usize);
    fn test(&self, i: usize) -> bool;
    fn is_zero(&self) -> bool;
    fn clear(&mut self);
    fn or_with(&mut self, other: &Self);
    fn and_with(&mut self, other: &Self);
    fn intersects(&self, other: &Self) -> bool;
    fn for_each(&self, f: impl FnMut(usize));
    fn words_mut(&mut self) -> &mut [u64];
}

impl Bits for u64 {
    #[inline]
    fn zero(_: usize) -> Self {
        0
    }
    #[inline]
    fn words(_: usize) -> usize {
        1
    }
    #[inline]
    fn set(&mut self, i: usize) {
        *self |= 1u64 << i;
    }
    #[inline]
    fn test(&self, i: usize) -> bool {
        *self & (1u64 << i) != 0
    }
    #[inline]
    fn is_zero(&self) -> bool {
        *self == 0
    }
    #[inline]
    fn clear(&mut self) {
        *self = 0;
    }
    #[inline]
    fn or_with(&mut self, other: &Self) {
        *self |= *other;
    }
    #[inline]
    fn and_with(&mut self, other: &Self) {
        *self &= *other;
    }
    #[inline]
    fn intersects(&self, other: &Self) -> bool {
        *self & *other != 0
    }
    #[inline]
    fn for_each(&self, mut f: impl FnMut(usize)) {
        let mut bits = *self;
        while bits != 0 {
            f(bits.trailing_zeros() as usize);
            bits &= bits - 1;
        }
    }
    #[inline]
    fn words_mut(&mut self) -> &mut [u64] {
        std::slice::from_mut(self)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub(super) struct Wide(Box<[u64]>);

impl Wide {
    #[inline]
    pub(super) fn unset(&mut self, i: usize) {
        self.0[i >> 6] &= !(1u64 << (i & 63));
    }
}

impl Bits for Wide {
    fn zero(words: usize) -> Self {
        Wide(vec![0u64; words].into_boxed_slice())
    }
    fn words(n_bits: usize) -> usize {
        n_bits.div_ceil(64).max(1)
    }
    #[inline]
    fn set(&mut self, i: usize) {
        self.0[i >> 6] |= 1u64 << (i & 63);
    }
    #[inline]
    fn test(&self, i: usize) -> bool {
        self.0[i >> 6] & (1u64 << (i & 63)) != 0
    }
    fn is_zero(&self) -> bool {
        self.0.iter().all(|&w| w == 0)
    }
    fn clear(&mut self) {
        self.0.fill(0);
    }
    fn or_with(&mut self, other: &Self) {
        for (a, b) in self.0.iter_mut().zip(other.0.iter()) {
            *a |= *b;
        }
    }
    fn and_with(&mut self, other: &Self) {
        for (a, b) in self.0.iter_mut().zip(other.0.iter()) {
            *a &= *b;
        }
    }
    fn intersects(&self, other: &Self) -> bool {
        self.0.iter().zip(other.0.iter()).any(|(a, b)| a & b != 0)
    }
    fn for_each(&self, mut f: impl FnMut(usize)) {
        for (w, &word) in self.0.iter().enumerate() {
            let mut bits = word;
            while bits != 0 {
                f(w * 64 + bits.trailing_zeros() as usize);
                bits &= bits - 1;
            }
        }
    }
    #[inline]
    fn words_mut(&mut self) -> &mut [u64] {
        &mut self.0
    }
}

#[derive(Debug, Clone, Copy)]
pub(super) struct ByteSketch(u64);

impl ByteSketch {
    pub(super) const ALL: ByteSketch = ByteSketch(u64::MAX);

    pub(super) fn of_last_bytes<'a>(strings: impl Iterator<Item = &'a [u8]>, ci: bool) -> Self {
        let mut bits = 0u64;
        for s in strings {
            match s.last() {
                None => return ByteSketch::ALL,
                Some(&b) => {
                    bits |= 1 << (b & 63);
                    if ci {
                        bits |= 1 << (b.to_ascii_lowercase() & 63);
                        bits |= 1 << (b.to_ascii_uppercase() & 63);
                    }
                    // A trailing `/` stands for any separator.
                    if b == b'/' {
                        bits |= 1 << (b'\\' & 63);
                    }
                }
            }
        }
        ByteSketch(bits)
    }

    #[inline]
    pub(super) fn may_end(self, s: &[u8]) -> bool {
        match s.last() {
            None => self.0 == ByteSketch::ALL.0,
            Some(&b) => self.0 & (1 << (b & 63)) != 0,
        }
    }
}

/// Sorts code point ranges and joins the ones that overlap or touch.
pub(crate) fn merge(ranges: &mut Vec<(u32, u32)>) {
    ranges.sort_unstable();
    ranges.dedup_by(|next, last| {
        let joins = next.0 <= last.1 + 1;
        if joins {
            last.1 = last.1.max(next.1);
        }
        joins
    });
}

/// A class (GLOB_SPEC §8): in `bits` the ASCII characters it takes, with
/// the negation and the separators applied; in `wide` its members past
/// ASCII, as sorted code point ranges before the negation.
#[derive(Debug, Clone, Default)]
pub(super) struct CharSet {
    bits: [u64; 2],
    wide: Box<[(u32, u32)]>,
    pub(super) negated: bool,
}

impl CharSet {
    pub(super) fn of(cls: &CharClass, ci: bool) -> Self {
        let mut set = CharSet {
            negated: cls.negated,
            ..CharSet::default()
        };
        let mut wide: Vec<(u32, u32)> = Vec::new();
        for &(lo, hi) in &cls.ranges {
            let (lo, hi) = (u32::from(lo), u32::from(hi));
            for c in lo..=hi.min(0x7f) {
                set.add(c as u8);
            }
            if hi >= 0x80 {
                wide.push((lo.max(0x80), hi));
            }
        }
        if ci {
            for b in b'A'..=b'Z' {
                if set.has(b) || set.has(b | 0x20) {
                    set.add(b);
                    set.add(b | 0x20);
                }
            }
        }
        if cls.negated {
            set.bits = set.bits.map(|w| !w);
        }
        for &b in b"/\\" {
            if crate::engine::bytes::is_sep(b) {
                set.bits[usize::from(b >> 6)] &= !(1 << (b & 63));
            }
        }
        merge(&mut wide);
        set.wide = wide.into_boxed_slice();
        set
    }

    pub(super) fn add(&mut self, b: u8) {
        self.bits[usize::from(b >> 6)] |= 1 << (b & 63);
    }

    /// Whether it takes the byte `b`, which only an ASCII one can be.
    #[inline]
    pub(super) fn has(&self, b: u8) -> bool {
        b < 0x80 && self.bits[usize::from(b >> 6)] >> (b & 63) & 1 != 0
    }

    /// Whether it takes the character `c`: a code point, or `LONE`.
    pub(super) fn takes(&self, c: u32) -> bool {
        if c < 0x80 {
            return self.has(c as u8);
        }
        let k = self.wide.partition_point(|&(_, hi)| hi < c);
        self.wide.get(k).is_some_and(|&(lo, _)| lo <= c) != self.negated
    }

    /// Whether it takes a character past ASCII, which can be longer than a
    /// byte.
    pub(super) fn is_wide(&self) -> bool {
        self.negated || !self.wide.is_empty()
    }

    pub(super) fn is_empty(&self) -> bool {
        self.bits == [0; 2] && !self.is_wide()
    }

    /// The ASCII characters it takes.
    pub(super) fn iter(&self) -> impl Iterator<Item = u8> + '_ {
        self.bits.iter().enumerate().flat_map(|(w, &word)| {
            std::iter::successors((word != 0).then_some(word), |&left| {
                let left = left & (left - 1);
                (left != 0).then_some(left)
            })
            .map(move |left| (w as u8) << 6 | left.trailing_zeros() as u8)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::CharSet;
    use crate::engine::bytes::{LONE, is_sep};
    use crate::parse::ast::{CharClass, Node};

    /// Under `ci` an ASCII letter is listed when its other case is. Past
    /// ASCII nothing folds here: compiling has spelled out every case of a
    /// letter as a class first (fold.rs).
    fn class_takes(cls: &CharClass, c: u32, ci: bool) -> bool {
        if c < 0x80 && is_sep(c as u8) {
            return false;
        }
        let listed = |c: u32| {
            cls.ranges
                .iter()
                .any(|&(lo, hi)| u32::from(lo) <= c && c <= u32::from(hi))
        };
        let letter = c < 0x80 && (c as u8).is_ascii_alphabetic();
        (listed(c) || (ci && letter && listed(c ^ 0x20))) != cls.negated
    }

    #[test]
    fn a_char_set_takes_what_its_class_does() {
        let wide = [
            0x80, 0xe8, 0xe9, 0xea, 0xff, 0x100, 0x4e00, 0x6c49, 0x9fa5, 0x1f600, LONE,
        ];
        for pattern in [
            "[a]",
            "[!a]",
            "[a-c]",
            "[!a-c]",
            "[]a]",
            "[]-]",
            "[a-]",
            "[\\]]",
            "[\\\\]",
            "[\x01-\x7f]",
            "[!\x01-\x7f]",
            "[\x1f-\x21]",
            "[?-A]",
            "[bbbbbb]",
            "[a-cb-dz]",
            "[!\u{e9}]",
            "[\u{e9}-\u{ff}]",
            "[a-\u{e9}]",
            "[\u{4e00}-\u{9fa5}\u{e9}]",
            "[!\u{6c49}\u{1f600}x]",
            "[\u{ff}\u{e9}-\u{100}]",
        ] {
            let ast = crate::parse::parse(pattern.as_bytes()).unwrap();
            let Node::Class(cls) = &ast.body else {
                panic!("{pattern} is not one class: {:?}", ast.body);
            };
            for ci in [false, true] {
                let set = CharSet::of(cls, ci);
                for c in (0..0x80).chain(wide) {
                    let want = class_takes(cls, c, ci);
                    assert_eq!(set.takes(c), want, "{pattern} (ci {ci}) at {c:#x}");
                }
            }
        }
    }
}
