use std::cmp::Ordering;

/// `/`, and `\` on Windows (GLOB_SPEC §2.2).
#[inline(always)]
pub(super) fn is_sep(b: u8) -> bool {
    std::path::is_separator(char::from(b))
}

/// On Windows an escaped `\` is a separator no segment holds, so the
/// literal matches nothing (GLOB_SPEC §4.2).
pub(super) fn has_escaped_sep(lit: &[u8]) -> bool {
    cfg!(windows) && lit.contains(&b'\\')
}

#[inline(always)]
pub(super) fn fold(b: u8, ci: bool) -> u8 {
    if ci { b.to_ascii_lowercase() } else { b }
}

/// A pattern `/` takes any separator, a separator byte of the pattern
/// takes nothing, and letters fold under `ci`.
#[inline(always)]
pub(super) fn pat_byte_eq(pat: u8, b: u8, ci: bool) -> bool {
    if pat == b'/' {
        is_sep(b)
    } else if is_sep(pat) {
        false
    } else if ci {
        pat.eq_ignore_ascii_case(&b)
    } else {
        pat == b
    }
}

/// Byte-wise, so short runs stay inline rather than calling `bcmp`.
#[inline(always)]
pub(super) fn affix_eq(part: &[u8], seg_part: &[u8], ci: bool) -> bool {
    debug_assert_eq!(part.len(), seg_part.len());
    if ci {
        part.iter()
            .zip(seg_part)
            .all(|(&a, &b)| a.eq_ignore_ascii_case(&b))
    } else {
        part.iter().zip(seg_part).all(|(a, b)| a == b)
    }
}

/// Last byte first: where extensions differ.
#[inline]
pub(super) fn ends_with_pattern(path: &[u8], suffix: &[u8], ci: bool) -> bool {
    path.len() >= suffix.len()
        && suffix
            .iter()
            .zip(&path[path.len() - suffix.len()..])
            .rev()
            .all(|(&s, &p)| pat_byte_eq(s, p, ci))
}

/// The order sorted literals are kept in: bytes as they are, unless
/// case-insensitive (folded) or on Windows (a path's separators as `/`).
pub(super) fn cmp_folded(lit: &[u8], path: &[u8], ci: bool) -> Ordering {
    if !ci && !cfg!(windows) {
        return lit.cmp(path);
    }
    let path_byte = |&b: &u8| if is_sep(b) { b'/' } else { fold(b, ci) };
    lit.iter()
        .map(|&b| fold(b, ci))
        .cmp(path.iter().map(path_byte))
}

/// Just past the segment that starts at `pos`.
#[inline]
pub(super) fn seg_end(path: &[u8], pos: usize) -> usize {
    let mut i = pos;
    while i < path.len() && !is_sep(path[i]) {
        i += 1;
    }
    i
}

/// The start of the segment that ends at `end`.
#[inline]
pub(super) fn seg_start(path: &[u8], end: usize) -> usize {
    let mut s = end;
    while s > 0 && !is_sep(path[s - 1]) {
        s -= 1;
    }
    s
}

/// A path byte that is a character of its own (GLOB_SPEC §2.1).
pub(super) const LONE: u32 = u32::MAX;

/// The character that starts at `i`, a character start: its code point,
/// or `LONE`, and its length (GLOB_SPEC §2.1).
pub(super) fn char_at(seg: &[u8], i: usize) -> (u32, usize) {
    let n = match seg[i] {
        b @ 0x00..=0x7f => return (u32::from(b), 1),
        0xc2..=0xdf => 2,
        0xe0..=0xef => 3,
        0xf0..=0xf4 => 4,
        _ => return (LONE, 1),
    };
    match seg.get(i..i + n).map(std::str::from_utf8) {
        Some(Ok(s)) => (u32::from(s.chars().next().unwrap()), n),
        _ => (LONE, 1),
    }
}

/// The character that ends at `end`, a character start or the end.
pub(super) fn char_before(seg: &[u8], end: usize) -> (u32, usize) {
    // It is the one at the nearest byte before that is no continuation
    // byte, if it reaches `end`; else the last byte is one of its own.
    let lead = (end.saturating_sub(4)..end)
        .rev()
        .find(|&k| seg[k] & 0xc0 != 0x80);
    match lead.map(|k| (k, char_at(seg, k))) {
        Some((k, (c, n))) if k + n == end => (c, n),
        _ => (LONE, 1),
    }
}
