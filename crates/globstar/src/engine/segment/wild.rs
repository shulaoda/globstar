use std::collections::HashMap;
use std::ops::Range;

use crate::engine::bytes::{affix_eq, char_at, char_before, fold};
use crate::parse::ast::{CharClass, Node};

use super::bits::{Bits, ByteSketch, CharSet, Wide};
use super::graph::{ACCEPT, Edges, Elem, INNER};
use super::{Bytes, SegmentMatcher};

pub(super) const NEVER: u32 = u32::MAX;

const LINEAR_SUFFIXES: usize = 4;
const GROUPS: usize = 32;
const GROUP_MASK: u8 = GROUPS as u8 - 1;

const MAX_SUFFIX_PRODUCT: usize = 1024;

#[derive(Debug, Clone)]
pub(super) struct Wild {
    pub(super) kind: WildKind,
    pub(super) min_len: u32,
    /// It can take more bytes than `min_len`: it holds a `*`, or a `?` or
    /// a class, whose character can be longer than a byte.
    pub(super) variable: bool,
    pub(super) dot_protect: bool,
    pub(super) any_seg: bool,
    /// It holds a `?` or a class that takes a character past ASCII, which
    /// can be longer than a byte.
    pub(super) wide: bool,
}

/// The rarer kinds are boxed, so an `Elem` stays 40 bytes.
#[derive(Debug, Clone)]
pub(super) enum WildKind {
    Affix(Affix),
    Suffixes(Box<SuffixSet>),
    Pieces(Box<Pieces>),
    Generic(Box<SegNfa>),
}

#[derive(Debug, Clone)]
pub(super) struct Affix {
    bytes: Bytes,
    split: u32,
}

#[derive(Debug, Clone)]
pub(super) struct SuffixSet {
    prefix: Bytes,
    pub(super) last: ByteSketch,
    suffixes: Bytes,
    bounds: Box<[u32]>,
    groups: Box<[u32]>,
    empty: bool,
}

#[derive(Debug, Clone)]
pub(super) struct Pieces {
    at: Box<[Pos]>,
    ends: Box<[u32]>,
    classes: Box<[CharSet]>,
}

#[derive(Debug, Clone, Copy)]
pub(super) enum Pos {
    Byte(u8),
    Any,
    Class(u16),
}

pub(super) fn concat_lits(nodes: &[&Node]) -> Bytes {
    fn lit(node: &Node) -> &[u8] {
        match node {
            Node::Literal(bytes) => bytes,
            _ => unreachable!("not a literal"),
        }
    }
    match nodes {
        [one] => Bytes::from(lit(one)),
        _ => {
            let mut acc = Vec::with_capacity(nodes.iter().map(|n| lit(n).len()).sum());
            for node in nodes {
                acc.extend_from_slice(lit(node));
            }
            acc.into_boxed_slice()
        }
    }
}

pub(super) fn compile_wild(nodes: &[&Node], dot: bool, ci: bool, pool: &mut usize) -> Wild {
    let mut idx = nodes
        .iter()
        .take_while(|n| matches!(n, Node::Literal(_)))
        .count();
    let prefix = concat_lits(&nodes[..idx]);
    let mut anychars = 0u32;
    let mut has_star = false;
    while idx < nodes.len() {
        match nodes[idx] {
            Node::Star => has_star = true,
            Node::AnyChar => anychars += 1,
            _ => break,
        }
        idx += 1;
    }
    // `Affix` and `SuffixSet` count bytes. One `?` beside a `*` takes at
    // least a byte, which is at least a character; any other `?` takes a
    // character of 1 to 4 bytes, which `Pieces` and the NFA read (GLOB_SPEC
    // §14.3).
    let suffixes = if anychars == 0 || (anychars == 1 && has_star) {
        suffix_product(&nodes[idx..], pool)
    } else {
        None
    };
    let Some(mut suffixes) = suffixes else {
        return Pieces::wild(nodes, dot, ci).unwrap_or_else(|| SegNfa::wild(nodes, dot, ci));
    };
    let dot_protect = !dot && prefix.is_empty() && (has_star || anychars > 0);
    let any_seg = prefix.is_empty() && has_star && suffixes.iter().any(|s| s.is_empty());
    let mut min_len = prefix.len() as u32 + anychars;
    let kind = if suffixes.len() == 1 {
        let suffix = suffixes.pop().unwrap();
        min_len += suffix.len() as u32;
        WildKind::Affix(Affix::new(prefix, suffix.into_boxed_slice()))
    } else {
        WildKind::Suffixes(Box::new(SuffixSet::new(prefix, suffixes, ci)))
    };
    Wild {
        min_len,
        kind,
        variable: has_star,
        dot_protect,
        any_seg,
        wide: false,
    }
}

fn suffix_product(nodes: &[&Node], pool: &mut usize) -> Option<Vec<Vec<u8>>> {
    if let [Node::Literal(bytes)] = nodes {
        return Some(vec![bytes.clone()]);
    }
    let (mut count, mut size, mut source) = (1usize, 1usize, 1usize);
    for node in nodes {
        match node {
            Node::Literal(bytes) => {
                size = size.saturating_add(count.saturating_mul(bytes.len()));
                source += bytes.len();
            }
            Node::Brace(branches) => {
                let mut branch_bytes = 0;
                for b in branches {
                    match b.seq() {
                        [] => branch_bytes += 1,
                        [Node::Literal(bytes)] => branch_bytes += bytes.len() + 1,
                        _ => return None,
                    }
                }
                if count > 1 && count * branches.len() > MAX_SUFFIX_PRODUCT {
                    return None;
                }
                size = (branches.len().saturating_mul(size - count))
                    .saturating_add(count.saturating_mul(branch_bytes));
                source += branch_bytes;
                count *= branches.len();
            }
            _ => return None,
        }
        if size > source.saturating_mul(4).saturating_add(*pool) {
            return None;
        }
    }
    *pool -= size.saturating_sub(source.saturating_mul(4));
    let mut parts: Vec<Vec<u8>> = vec![Vec::new()];
    for node in nodes {
        match node {
            Node::Literal(bytes) => {
                for p in parts.iter_mut() {
                    p.extend_from_slice(bytes);
                }
            }
            Node::Brace(branches) => {
                let mut next = Vec::with_capacity(parts.len() * branches.len());
                for p in &parts {
                    for b in branches {
                        let l: &[u8] = match b.seq() {
                            [Node::Literal(bytes)] => bytes,
                            _ => &[],
                        };
                        let mut v = Vec::with_capacity(p.len() + l.len());
                        v.extend_from_slice(p);
                        v.extend_from_slice(l);
                        next.push(v);
                    }
                }
                parts = next;
            }
            _ => unreachable!("counted above"),
        }
    }
    Some(parts)
}

impl Wild {
    pub(super) fn weight(&self) -> usize {
        match &self.kind {
            WildKind::Affix(_) => 1,
            WildKind::Suffixes(set) => set.bounds.len(),
            WildKind::Pieces(pieces) => pieces.at.len().max(1),
            WildKind::Generic(nfa) => nfa.states(),
        }
    }

    /// A brace can leave the segment empty with no `*` taking that empty
    /// name, so as the last element it names the directory before it
    /// (GLOB_SPEC §15.2).
    pub(super) fn names_dir(&self) -> bool {
        match &self.kind {
            WildKind::Suffixes(set) => !self.variable && self.min_len == 0 && set.has_empty(),
            WildKind::Generic(nfa) => nfa.names_dir(),
            WildKind::Affix(_) | WildKind::Pieces(_) => false,
        }
    }
}

impl Affix {
    pub(super) fn new(prefix: Bytes, suffix: Bytes) -> Self {
        let split = prefix.len() as u32;
        let bytes = match (prefix.is_empty(), suffix.is_empty()) {
            (true, _) => suffix,
            (_, true) => prefix,
            _ => [&prefix[..], &suffix[..]].concat().into_boxed_slice(),
        };
        Affix { bytes, split }
    }

    #[inline]
    pub(super) fn parts(&self) -> (&[u8], &[u8]) {
        self.bytes.split_at(self.split as usize)
    }
}

impl SuffixSet {
    pub(super) fn prefix(&self) -> &[u8] {
        &self.prefix
    }

    pub(super) fn has_empty(&self) -> bool {
        self.empty
    }

    pub(super) fn iter(&self) -> impl Iterator<Item = &[u8]> {
        self.bounds
            .windows(2)
            .map(|w| &self.suffixes[w[0] as usize..w[1] as usize])
    }

    fn new(prefix: Bytes, suffixes: Vec<Vec<u8>>, ci: bool) -> Self {
        let last = ByteSketch::of_last_bytes(suffixes.iter().map(|s| &s[..]), ci);
        let empty = suffixes.iter().any(Vec::is_empty);
        let group = |s: &[u8]| (fold(s[s.len() - 1], ci) & GROUP_MASK) as usize;
        let nonempty = || suffixes.iter().filter(|s| !s.is_empty());
        let mut groups = [0u32; GROUPS + 1];
        let mut at = [0u32; GROUPS + 1];
        for s in nonempty() {
            let g = group(s) + 1;
            groups[g] += 1;
            at[g] += s.len() as u32;
        }
        for g in 1..=GROUPS {
            groups[g] += groups[g - 1];
            at[g] += at[g - 1];
        }
        let mut bytes = vec![0u8; at[GROUPS] as usize];
        let mut bounds = vec![0u32; groups[GROUPS] as usize + 1];
        let mut next = groups;
        for s in nonempty() {
            let g = group(s);
            let (k, start) = (next[g] as usize, at[g] as usize);
            bytes[start..start + s.len()].copy_from_slice(s);
            bounds[k + 1] = (start + s.len()) as u32;
            next[g] += 1;
            at[g] += s.len() as u32;
        }
        let groups = if groups[GROUPS] as usize <= LINEAR_SUFFIXES {
            Box::default()
        } else {
            Box::from(&groups[..])
        };
        SuffixSet {
            prefix,
            last,
            suffixes: bytes.into_boxed_slice(),
            bounds: bounds.into_boxed_slice(),
            groups,
            empty,
        }
    }

    /// Out of line: inlined, it weighed on every other wildcard kind.
    #[inline(never)]
    fn ends(&self, seg: &[u8], room: usize, variable: bool, ci: bool) -> bool {
        let Some(&last) = seg.last() else {
            return false;
        };
        let bounds = if self.groups.is_empty() {
            if !self.last.may_end(seg) {
                return false;
            }
            &self.bounds[..]
        } else {
            let g = (fold(last, ci) & GROUP_MASK) as usize;
            &self.bounds[self.groups[g] as usize..=self.groups[g + 1] as usize]
        };
        for k in 1..bounds.len() {
            let suffix = &self.suffixes[bounds[k - 1] as usize..bounds[k] as usize];
            if suffix.len() <= room
                && (variable || suffix.len() == room)
                && affix_eq(suffix, &seg[seg.len() - suffix.len()..], ci)
            {
                return true;
            }
        }
        false
    }
}

impl SegmentMatcher {
    #[inline(always)]
    pub(super) fn wild_consumes(&self, w: &Wild, seg: &[u8]) -> bool {
        if w.dot_protect && seg.first() == Some(&b'.') {
            return false;
        }
        let len = seg.len();
        match &w.kind {
            WildKind::Affix(affix) => {
                let need = w.min_len as usize;
                if len < need || (!w.variable && len != need) {
                    return false;
                }
                let (prefix, suffix) = affix.parts();
                self.affix_eq(prefix, &seg[..prefix.len()])
                    && self.affix_eq(suffix, &seg[len - suffix.len()..])
            }
            WildKind::Suffixes(set) => {
                let Some(room) = len.checked_sub(w.min_len as usize) else {
                    return false;
                };
                if !self.affix_eq(&set.prefix, &seg[..set.prefix.len()]) {
                    return false;
                }
                (set.empty && (w.variable || room == 0))
                    || set.ends(seg, room, w.variable, self.case_insensitive)
            }
            WildKind::Pieces(pieces) => {
                let need = w.min_len as usize;
                if len < need || (!w.variable && len != need) {
                    return false;
                }
                pieces.matches(seg, w.wide, self.case_insensitive)
            }
            WildKind::Generic(nfa) => nfa.matches(seg, w.wide),
        }
    }
}

impl Pos {
    #[inline(always)]
    fn takes(self, b: u8, classes: &[CharSet], ci: bool) -> bool {
        match self {
            Pos::Byte(x) => fold(b, ci) == x,
            Pos::Any => true,
            Pos::Class(k) => classes[usize::from(k)].has(b),
        }
    }

    /// The bytes it takes where the byte `b` and the character `(c, n)`
    /// are read: `1` for a byte of a literal, `n`, or none.
    #[inline]
    fn takes_char(
        self,
        b: u8,
        (c, n): (u32, usize),
        classes: &[CharSet],
        ci: bool,
    ) -> Option<usize> {
        match self {
            Pos::Byte(x) => (fold(b, ci) == x).then_some(1),
            Pos::Any => Some(n),
            Pos::Class(k) => classes[usize::from(k)].takes(c).then_some(n),
        }
    }
}

impl Pieces {
    pub(super) fn count(&self) -> usize {
        self.ends.len()
    }

    pub(super) fn class(&self, k: u16) -> &CharSet {
        &self.classes[usize::from(k)]
    }

    fn wild(nodes: &[&Node], dot: bool, ci: bool) -> Option<Wild> {
        if !nodes.iter().all(|n| {
            matches!(
                n,
                Node::Literal(_) | Node::AnyChar | Node::Star | Node::Class(_)
            )
        }) {
            return None;
        }
        let mut at = Vec::new();
        let mut ends = Vec::new();
        let mut classes: Vec<CharSet> = Vec::new();
        let mut index: HashMap<&CharClass, u16> = HashMap::new();
        let mut star = false;
        let mut wide = false;
        for node in nodes {
            match node {
                Node::Literal(bytes) => at.extend(bytes.iter().map(|&b| Pos::Byte(fold(b, ci)))),
                Node::AnyChar => {
                    wide = true;
                    at.push(Pos::Any);
                }
                Node::Class(cls) => {
                    let k = match index.get(cls) {
                        Some(&k) => k,
                        None => {
                            let k = u16::try_from(classes.len()).ok()?;
                            let set = CharSet::of(cls, ci);
                            wide |= set.is_wide();
                            index.insert(cls, k);
                            classes.push(set);
                            k
                        }
                    };
                    at.push(Pos::Class(k));
                }
                Node::Star if star => continue,
                Node::Star => ends.push(at.len() as u32),
                _ => unreachable!("not a piece's node"),
            }
            star = matches!(node, Node::Star);
        }
        ends.push(at.len() as u32);
        let can_lit_dot = match (nodes[0], at.first()) {
            (Node::Literal(bytes), _) => bytes[0] == b'.',
            (Node::Class(cls), Some(&Pos::Class(k))) => {
                !cls.negated && classes[usize::from(k)].has(b'.')
            }
            _ => false,
        };
        let min_len = if classes.iter().any(CharSet::is_empty) {
            NEVER
        } else {
            at.len() as u32
        };
        Some(Wild {
            min_len,
            variable: ends.len() > 1 || wide,
            dot_protect: !dot && !can_lit_dot,
            any_seg: false,
            wide,
            kind: WildKind::Pieces(Box::new(Pieces {
                at: at.into_boxed_slice(),
                ends: ends.into_boxed_slice(),
                classes: classes.into_boxed_slice(),
            })),
        })
    }

    #[inline]
    pub(super) fn piece(&self, k: usize) -> &[Pos] {
        let from = if k == 0 { 0 } else { self.ends[k - 1] as usize };
        &self.at[from..self.ends[k] as usize]
    }

    #[inline(never)]
    fn matches(&self, seg: &[u8], wide: bool, ci: bool) -> bool {
        if wide && !seg.is_ascii() {
            return self.matches_chars(seg, ci);
        }
        let last = self.ends.len() - 1;
        let first = self.piece(0);
        if last == 0 {
            return seg.len() == first.len() && self.fits(first, seg, ci);
        }
        let end = self.piece(last);
        let to = seg.len() - end.len();
        if !self.fits(end, &seg[to..], ci) || !self.fits(first, &seg[..first.len()], ci) {
            return false;
        }
        let mut from = first.len();
        for k in 1..last {
            match self.scan(self.piece(k), seg, from, to, ci) {
                Some(end) => from = end,
                None => return false,
            }
        }
        true
    }

    #[inline(always)]
    fn fits(&self, piece: &[Pos], seg: &[u8], ci: bool) -> bool {
        piece
            .iter()
            .zip(seg)
            .rev()
            .all(|(&p, &b)| p.takes(b, &self.classes, ci))
    }

    fn scan(&self, piece: &[Pos], seg: &[u8], from: usize, to: usize, ci: bool) -> Option<usize> {
        let m = piece.len();
        (from..(to + 1).checked_sub(m)?)
            .find(|&k| self.fits(piece, &seg[k..k + m], ci))
            .map(|k| k + m)
    }

    /// `matches` on a segment past ASCII, where a `?` or a wide class
    /// takes a whole character of 1 to 4 bytes (GLOB_SPEC §14.3).
    #[inline(never)]
    fn matches_chars(&self, seg: &[u8], ci: bool) -> bool {
        let last = self.ends.len() - 1;
        let Some(mut from) = self.fit_from(self.piece(0), seg, 0, ci) else {
            return false;
        };
        if last == 0 {
            return from == seg.len();
        }
        let Some(to) = self.fit_back(self.piece(last), seg, ci) else {
            return false;
        };
        for k in 1..last {
            // A piece starts at a character, so the search steps by them.
            let mut at = from;
            from = loop {
                if at >= to {
                    return false;
                }
                match self.fit_from(self.piece(k), seg, at, ci) {
                    Some(end) => break end,
                    None => at += char_at(seg, at).1,
                }
            };
        }
        from <= to
    }

    /// Where `piece` ends when it starts at `at`, if it fits there.
    fn fit_from(&self, piece: &[Pos], seg: &[u8], mut at: usize, ci: bool) -> Option<usize> {
        for &p in piece {
            let &b = seg.get(at)?;
            at += p.takes_char(b, char_at(seg, at), &self.classes, ci)?;
        }
        Some(at)
    }

    /// Where the last piece starts when it ends with the segment.
    fn fit_back(&self, piece: &[Pos], seg: &[u8], ci: bool) -> Option<usize> {
        let mut end = seg.len();
        for &p in piece.iter().rev() {
            let b = seg[end.checked_sub(1)?];
            end -= p.takes_char(b, char_before(seg, end), &self.classes, ci)?;
        }
        Some(end)
    }
}

const UNSET: u32 = u32::MAX;

const MAX_CLOSURE_BYTES: usize = 128 * 1024;

#[derive(Debug, Clone)]
pub(super) enum SegNfa {
    Small(SegNfaImpl<u64>),
    Wide(SegNfaImpl<Wide>),
}

#[derive(Debug, Clone)]
pub(super) struct SegNfaImpl<B: Bits> {
    states: Box<[SegState]>,
    init: B,
    init_dot_blocked: B,
    closures: Box<[B]>,
    accept: usize,
    words: usize,
    /// The entry reaches the exit through splits alone.
    names_dir: bool,
}

#[derive(Debug, Clone)]
enum SegState {
    Byte(u8, u32),
    Class(Box<CharSet>, u32),
    /// A `?` takes one character and moves to `.0`; a `*` is its own `.0`,
    /// takes a byte at a time and leaves by the ε-edge `.1`. One kind keeps
    /// the hot loop at three arms.
    Any(u32, u32),
    /// ε-edges to `.0` and `.1`; a jump leaves `.1` unset.
    Split(u32, u32),
    /// The segment may end here: the in-segment NFA's last state, or a
    /// glued piece's end at graph node `.0`.
    Exit(u32),
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct Lengths {
    low: u64,
    tail: u32,
}

#[derive(Debug, Clone)]
pub(super) struct GlueNfa {
    states: Box<[SegState]>,
    closures: Box<[Wide]>,
    words: usize,
    spans: Box<[(u32, u32)]>,
    wide: bool,
}

struct SegBuilder {
    states: Vec<SegState>,
    tails: Vec<u32>,
    ci: bool,
    /// A `?` or a class that takes a character past ASCII is among the
    /// states.
    wide: bool,
}

impl SegNfa {
    fn wild(nodes: &[&Node], dot: bool, ci: bool) -> Wild {
        let mut builder = SegBuilder {
            states: Vec::with_capacity(16),
            tails: Vec::new(),
            ci,
            wide: false,
        };
        let entry = builder.compile_nodes(nodes.iter().copied()) as usize;
        let accept = builder.alloc(SegState::Exit(UNSET));
        for t in std::mem::take(&mut builder.tails) {
            builder.patch(t, accept);
        }
        let wide = builder.wide;
        let states = builder.states.into_boxed_slice();
        if states.len() <= 64 {
            Self::build(states, entry, dot, wide, SegNfa::Small)
        } else {
            Self::build(states, entry, dot, wide, SegNfa::Wide)
        }
    }

    fn build<B: Bits>(
        states: Box<[SegState]>,
        entry: usize,
        dot: bool,
        wide: bool,
        kind: fn(SegNfaImpl<B>) -> SegNfa,
    ) -> Wild {
        let n = states.len();
        let words = B::words(n);
        let closures = if n * words * 8 <= MAX_CLOSURE_BYTES {
            closures(&states, words)
        } else {
            Box::default()
        };
        let entry_set = |block| {
            let mut set = B::zero(words);
            set.set(entry);
            close(&states, &mut set, block);
            set
        };
        let init = entry_set(false);
        let init_dot_blocked = if dot { init.clone() } else { entry_set(true) };
        let mut can_lit_dot = false;
        init_dot_blocked.for_each(|s| match &states[s] {
            SegState::Byte(x, _) => can_lit_dot |= *x == b'.',
            SegState::Class(cls, _) => can_lit_dot |= cls.has(b'.'),
            _ => {}
        });
        let mut good = B::zero(words);
        reach(&states, entry..n, true, false, &mut good);
        let satisfiable = good.test(entry);
        let mut plain = B::zero(words);
        reach(&states, entry..n, true, true, &mut plain);
        let nfa = SegNfaImpl {
            states,
            init,
            init_dot_blocked,
            closures,
            accept: n - 1,
            words,
            names_dir: plain.test(entry),
        };
        Wild {
            min_len: if satisfiable { 0 } else { NEVER },
            variable: true,
            dot_protect: !dot && !can_lit_dot,
            any_seg: nfa.any_seg(),
            wide,
            kind: WildKind::Generic(Box::new(kind(nfa))),
        }
    }

    fn matches(&self, seg: &[u8], wide: bool) -> bool {
        match self {
            SegNfa::Small(n) => n.matches(seg, wide),
            SegNfa::Wide(n) => n.matches(seg, wide),
        }
    }

    fn states(&self) -> usize {
        match self {
            SegNfa::Small(n) => n.states.len(),
            SegNfa::Wide(n) => n.states.len(),
        }
    }

    fn names_dir(&self) -> bool {
        match self {
            SegNfa::Small(n) => n.names_dir,
            SegNfa::Wide(n) => n.names_dir,
        }
    }
}

impl<B: Bits> SegNfaImpl<B> {
    #[inline]
    fn matches(&self, seg: &[u8], wide: bool) -> bool {
        if wide && !seg.is_ascii() {
            return self.matches_chars(seg);
        }
        run(
            &self.states,
            &self.closures,
            self.start(seg),
            seg,
            self.words,
        )
        .test(self.accept)
    }

    /// `matches` on a segment past ASCII, where a `?` or a wide class
    /// takes a whole character of 1 to 4 bytes (GLOB_SPEC §14.3).
    #[inline(never)]
    fn matches_chars(&self, seg: &[u8]) -> bool {
        run_chars(
            &self.states,
            &self.closures,
            self.start(seg),
            seg,
            self.words,
        )
        .test(self.accept)
    }

    /// The states before the first byte, a leading `.` blocking those that
    /// may not take it.
    #[inline]
    fn start(&self, seg: &[u8]) -> B {
        if seg.first() == Some(&b'.') {
            self.init_dot_blocked.clone()
        } else {
            self.init.clone()
        }
    }

    fn any_seg(&self) -> bool {
        let mut any = false;
        self.init
            .for_each(|s| any |= matches!(self.states[s], SegState::Any(..)));
        any && wild_lengths(&self.states, &self.init)[self.accept].all_nonempty()
    }
}

impl Lengths {
    const NONE: Lengths = Lengths {
        low: 0,
        tail: u32::MAX,
    };

    fn add(&mut self, other: Lengths) {
        self.low |= other.low;
        self.tail = self.tail.min(other.tail);
    }

    fn shift(self) -> Lengths {
        Lengths {
            low: self.low << 1,
            tail: self.tail.saturating_add(1),
        }
    }

    fn star(self) -> Lengths {
        let least = if self.low == 0 {
            self.tail
        } else {
            self.low.trailing_zeros()
        };
        Lengths {
            low: self.low,
            tail: self.tail.min(least),
        }
    }

    fn all_nonempty(self) -> bool {
        let run = if self.tail < 64 {
            u64::MAX << self.tail
        } else {
            0
        };
        self.tail <= 64 && (self.low | run | 1) == u64::MAX
    }
}

fn wild_lengths<B: Bits>(states: &[SegState], entry: &B) -> Vec<Lengths> {
    let mut at = vec![Lengths::NONE; states.len()];
    entry.for_each(|s| at[s].low |= 1);
    for s in 0..states.len() {
        let mut here = at[s];
        if here == Lengths::NONE {
            continue;
        }
        let (a, b, by) = match states[s] {
            SegState::Split(a, b) => (a, b, here),
            SegState::Any(next, exit) if next as usize == s => {
                here = here.star();
                at[s] = here;
                (exit, UNSET, here)
            }
            SegState::Any(next, _) => (next, UNSET, here.shift()),
            _ => continue,
        };
        for t in [a, b] {
            if t != UNSET {
                at[t as usize].add(by);
            }
        }
    }
    at
}

/// The states of `span` that reach an exit, through no character when
/// `empty`.
fn reach<B: Bits>(
    states: &[SegState],
    span: Range<usize>,
    exit_on: bool,
    empty: bool,
    good: &mut B,
) {
    for s in span.rev() {
        let to = |t: u32| t != UNSET && t as usize != s && good.test(t as usize);
        let on = match &states[s] {
            SegState::Exit(_) => exit_on,
            SegState::Split(a, b) => to(*a) || to(*b),
            _ if empty => false,
            SegState::Class(cls, _) if cls.is_empty() => false,
            SegState::Byte(_, n) | SegState::Class(_, n) => to(*n),
            SegState::Any(a, b) => to(*a) || to(*b),
        };
        if on {
            good.set(s);
        }
    }
}

/// The word being swept stays in a register, where most edges land.
fn close<B: Bits>(states: &[SegState], set: &mut B, block: bool) {
    let words = set.words_mut();
    for w in 0..words.len() {
        let mut word = words[w];
        let mut todo = word;
        while todo != 0 {
            let bit = todo.isolate_lowest_one();
            todo ^= bit;
            let s = w * 64 + bit.trailing_zeros() as usize;
            let (a, b, stays) = match &states[s] {
                SegState::Split(a, b) => (*a, *b, false),
                SegState::Any(..) if block => (UNSET, UNSET, false),
                SegState::Any(_, exit) if *exit != UNSET => (*exit, UNSET, true),
                SegState::Class(cls, _) if block && cls.negated => (UNSET, UNSET, false),
                SegState::Byte(..)
                | SegState::Class(..)
                | SegState::Any(..)
                | SegState::Exit(_) => {
                    continue;
                }
            };
            if !stays {
                word ^= bit;
            }
            for t in [a, b] {
                if t == UNSET {
                    continue;
                }
                let tb = 1u64 << (t & 63);
                if t as usize >> 6 == w {
                    word |= tb;
                    todo |= tb;
                } else {
                    words[t as usize >> 6] |= tb;
                }
            }
        }
        words[w] = word;
    }
}

/// Forced inline: it is the in-segment NFAs' whole inner loop.
#[inline(always)]
fn run<B: Bits>(states: &[SegState], closures: &[B], mut active: B, seg: &[u8], words: usize) -> B {
    let mut next = B::zero(words);
    if closures.is_empty() {
        for &c in seg {
            if active.is_zero() {
                break;
            }
            next.clear();
            active.for_each(|s| match &states[s] {
                SegState::Byte(b, nx) if *b == c => next.set(*nx as usize),
                SegState::Class(cls, nx) if cls.has(c) => next.set(*nx as usize),
                SegState::Any(nx, _) => next.set(*nx as usize),
                _ => {}
            });
            close(states, &mut next, false);
            std::mem::swap(&mut active, &mut next);
        }
        return active;
    }
    for &c in seg {
        if active.is_zero() {
            break;
        }
        next.clear();
        active.for_each(|s| match &states[s] {
            SegState::Byte(b, nx) if *b == c => next.or_with(&closures[*nx as usize]),
            SegState::Class(cls, nx) if cls.has(c) => next.or_with(&closures[*nx as usize]),
            SegState::Any(nx, _) => next.or_with(&closures[*nx as usize]),
            _ => {}
        });
        std::mem::swap(&mut active, &mut next);
    }
    active
}

/// `run` on a segment past ASCII: a `?` or a class takes a whole character
/// of 1 to 4 bytes, so its target is reached that many bytes on (GLOB_SPEC
/// §14.3). `later[k]` holds the states reached `k + 2` bytes on.
#[inline(never)]
fn run_chars<B: Bits>(
    states: &[SegState],
    closures: &[B],
    mut active: B,
    seg: &[u8],
    words: usize,
) -> B {
    let mut next = B::zero(words);
    let mut later = [B::zero(words), B::zero(words), B::zero(words)];
    let mut char_end = 0;
    for (i, &b) in seg.iter().enumerate() {
        let ch = (i >= char_end).then(|| char_at(seg, i));
        if let Some((_, n)) = ch {
            char_end = i + n;
        }
        next.clear();
        next.or_with(&later[0]);
        later.rotate_left(1);
        later[2].clear();
        active.for_each(|s| {
            let (to, n) = match (&states[s], ch) {
                (SegState::Byte(x, nx), _) if *x == b => (*nx as usize, 1),
                (SegState::Any(nx, _), _) if *nx as usize == s => (s, 1),
                (SegState::Any(nx, _), Some((_, n))) => (*nx as usize, n),
                (SegState::Class(cls, nx), Some((c, n))) if cls.takes(c) => (*nx as usize, n),
                _ => return,
            };
            let set = if n == 1 { &mut next } else { &mut later[n - 2] };
            match closures.get(to) {
                Some(closed) => set.or_with(closed),
                None => set.set(to),
            }
        });
        if closures.is_empty() {
            close(states, &mut next, false);
        }
        std::mem::swap(&mut active, &mut next);
    }
    active
}

fn closures<B: Bits>(states: &[SegState], words: usize) -> Box<[B]> {
    let n = states.len();
    // State `t` sits at `n - 1 - t` until the final reverse.
    let mut out: Vec<B> = Vec::with_capacity(n);
    for s in (0..n).rev() {
        let done = |t: u32| &out[n - 1 - t as usize];
        let c = match &states[s] {
            SegState::Split(a, b) => {
                let mut c = done(*a).clone();
                if *b != UNSET {
                    c.or_with(done(*b));
                }
                c
            }
            SegState::Any(_, exit) if *exit != UNSET => {
                let mut c = done(*exit).clone();
                c.set(s);
                c
            }
            _ => {
                let mut c = B::zero(words);
                c.set(s);
                c
            }
        };
        out.push(c);
    }
    out.reverse();
    out.into_boxed_slice()
}

impl GlueNfa {
    pub(super) fn new(
        elems: &mut [Elem],
        edges: &Edges,
        glued: &[bool],
        pieces: &[Vec<&Node>],
        ci: bool,
    ) -> Self {
        let n = elems.len();
        let glued_to = |t: u32| t != ACCEPT && glued[t as usize];
        let mut builder = SegBuilder {
            states: Vec::new(),
            tails: Vec::new(),
            ci,
            wide: false,
        };
        let mut spans = vec![(0, 0); n];
        let mut waiting: Vec<Vec<u32>> = vec![Vec::new(); n];
        for i in 0..n {
            let succ = edges.succ(i);
            if !glued[i] && !succ.iter().any(|&t| glued_to(t)) {
                continue;
            }
            let first = builder.states.len() as u32;
            let (lit, one);
            let nodes: &[&Node] = match &elems[i] {
                Elem::Lit(bytes) => {
                    lit = Node::Literal(bytes.to_vec());
                    one = [&lit];
                    &one
                }
                Elem::Wild(_) => &pieces[i],
                Elem::Join => &[],
                _ => unreachable!("a globstar is never glued"),
            };
            let entry = builder.compile_nodes(nodes.iter().copied());
            for s in std::mem::take(&mut waiting[i]) {
                builder.patch(s, entry);
            }
            let tails = std::mem::take(&mut builder.tails);
            let exit = succ.iter().any(|&t| !glued_to(t));
            let glues = succ.iter().filter(|&&t| glued_to(t));
            let ways = usize::from(exit) + glues.clone().count();
            let fan = builder.states.len();
            for _ in 1..ways {
                builder.alloc(SegState::Split(UNSET, UNSET));
            }
            let mut leaves = Vec::with_capacity(ways);
            if exit {
                leaves.push(builder.alloc(SegState::Exit(i as u32)));
            }
            for &t in glues {
                let s = builder.alloc(SegState::Split(UNSET, UNSET));
                waiting[t as usize].push(s);
                leaves.push(s);
            }
            let fan_entry = builder.fan(fan, &leaves);
            for t in tails {
                builder.patch(t, fan_entry);
            }
            spans[i] = (first, builder.states.len() as u32);
            elems[i] = Elem::Piece(if glued[i] { INNER } else { entry });
        }
        let wide = builder.wide;
        let states = builder.states.into_boxed_slice();
        let words = Wide::words(states.len());
        let closures = if states.len() * words * 8 <= MAX_CLOSURE_BYTES {
            closures(&states, words)
        } else {
            Box::default()
        };
        GlueNfa {
            states,
            closures,
            words,
            spans: spans.into_boxed_slice(),
            wide,
        }
    }

    pub(super) fn set(&self) -> Wide {
        Wide::zero(self.words)
    }

    pub(super) fn exits(
        &self,
        mut active: Wide,
        seg: &[u8],
        dot: bool,
        mut exit: impl FnMut(usize),
    ) {
        close(
            &self.states,
            &mut active,
            !dot && seg.first() == Some(&b'.'),
        );
        let end = if self.wide && !seg.is_ascii() {
            run_chars(&self.states, &self.closures, active, seg, self.words)
        } else {
            run(&self.states, &self.closures, active, seg, self.words)
        };
        end.for_each(|s| {
            if let SegState::Exit(node) = self.states[s] {
                exit(node as usize);
            }
        });
    }

    pub(super) fn any_exits(&self, entries: &Wide, mut exit: impl FnMut(usize)) {
        let at = wild_lengths(&self.states, entries);
        for (state, lengths) in self.states.iter().zip(at) {
            if let SegState::Exit(node) = state
                && lengths.all_nonempty()
            {
                exit(*node as usize);
            }
        }
    }

    pub(super) fn reach(&self, node: usize, exit_on: bool, empty: bool, good: &mut Wide) -> bool {
        let (lo, hi) = self.spans[node];
        reach(&self.states, lo as usize..hi as usize, exit_on, empty, good);
        lo < hi && good.test(lo as usize)
    }
}

impl SegBuilder {
    fn alloc(&mut self, s: SegState) -> u32 {
        self.states.push(s);
        (self.states.len() - 1) as u32
    }

    fn patch(&mut self, state: u32, target: u32) {
        match &mut self.states[state as usize] {
            SegState::Any(n, exit) if *n == state => *exit = target,
            SegState::Byte(_, n)
            | SegState::Class(_, n)
            | SegState::Any(n, _)
            | SegState::Split(n, _) => *n = target,
            SegState::Exit(_) => unreachable!(),
        }
    }

    fn fan(&mut self, first: usize, leaves: &[u32]) -> u32 {
        let last = leaves.len() - 1;
        for k in 0..last {
            let rest = if k + 1 < last {
                (first + k + 1) as u32
            } else {
                leaves[last]
            };
            self.states[first + k] = SegState::Split(leaves[k], rest);
        }
        if last == 0 { leaves[0] } else { first as u32 }
    }

    fn compile_nodes<'a>(&mut self, nodes: impl IntoIterator<Item = &'a Node>) -> u32 {
        let mut entry: Option<u32> = None;
        let mut pending: Vec<u32> = Vec::new();
        for node in nodes {
            let (node_entry, mut node_tails) = self.compile_node(node);
            for t in pending.drain(..) {
                self.patch(t, node_entry);
            }
            pending.append(&mut node_tails);
            if entry.is_none() {
                entry = Some(node_entry);
            }
        }
        self.tails.append(&mut pending);
        entry.unwrap_or_else(|| {
            let s = self.alloc(SegState::Split(UNSET, UNSET));
            self.tails.push(s);
            s
        })
    }

    fn compile_node(&mut self, node: &Node) -> (u32, Vec<u32>) {
        match node {
            Node::Literal(bytes) => {
                debug_assert!(!bytes.is_empty());
                let entry = self.lit_state(bytes[0]);
                let mut prev = entry;
                for &b in &bytes[1..] {
                    let s = self.lit_state(b);
                    self.patch(prev, s);
                    prev = s;
                }
                (entry, vec![prev])
            }
            Node::AnyChar => {
                self.wide = true;
                let s = self.alloc(SegState::Any(UNSET, UNSET));
                (s, vec![s])
            }
            Node::Class(cls) => {
                let set = CharSet::of(cls, self.ci);
                self.wide |= set.is_wide();
                let s = self.alloc(SegState::Class(Box::new(set), UNSET));
                (s, vec![s])
            }
            Node::Star => {
                let s = self.states.len() as u32;
                self.alloc(SegState::Any(s, UNSET));
                (s, vec![s])
            }
            Node::Brace(branches) => {
                debug_assert!(!branches.is_empty());
                let first = self.states.len();
                for _ in 1..branches.len() {
                    self.alloc(SegState::Split(UNSET, UNSET));
                }
                let mut entries = Vec::with_capacity(branches.len());
                let mut tails: Vec<u32> = Vec::new();
                for branch in branches {
                    entries.push(self.compile_nodes(branch.seq().iter()));
                    tails.append(&mut self.tails);
                }
                (self.fan(first, &entries), tails)
            }
            _ => unreachable!("separator-crossing node inside a segment"),
        }
    }

    fn lit_state(&mut self, b: u8) -> u32 {
        if !(self.ci && b.is_ascii_alphabetic()) {
            return self.alloc(SegState::Byte(b, UNSET));
        }
        let mut set = CharSet::default();
        set.add(b.to_ascii_lowercase());
        set.add(b.to_ascii_uppercase());
        self.alloc(SegState::Class(Box::new(set), UNSET))
    }
}

#[cfg(test)]
mod tests {
    use super::{Pieces, SegNfa, Wild, WildKind};
    use crate::parse::ast::Node;

    fn nodes(ast: &Node) -> Vec<&Node> {
        match ast {
            Node::Concat(nodes) => nodes.iter().collect(),
            node => vec![node],
        }
    }

    fn strings(units: &[&str], most: usize) -> Vec<String> {
        let mut out = vec![String::new()];
        let mut from = 0;
        for _ in 0..most {
            let to = out.len();
            for k in from..to {
                for u in units {
                    out.push(format!("{}{u}", out[k]));
                }
            }
            from = to;
        }
        out
    }

    fn takes(w: &Wild, seg: &[u8], ci: bool) -> bool {
        if w.dot_protect && seg.first() == Some(&b'.') {
            return false;
        }
        let (len, need) = (seg.len(), w.min_len as usize);
        match &w.kind {
            WildKind::Pieces(p) => {
                len >= need && (w.variable || len == need) && p.matches(seg, w.wide, ci)
            }
            WildKind::Generic(nfa) => nfa.matches(seg, w.wide),
            _ => unreachable!(),
        }
    }

    #[test]
    fn pieces_take_what_the_nfa_does() {
        let tokens = ["a", "B", ".", "?", "*", "[ab]", "[!a]", "[.b]"];
        let ascii = (strings(&tokens, 4), strings(&["a", "b", ".", "A"], 3));
        let tokens = [
            "a",
            "\u{e9}",
            "?",
            "*",
            "[!a]",
            "[!\u{e9}]",
            "[\u{e9}\u{6c49}]",
        ];
        let units = ["a", "\u{e9}", "\u{6c49}", "\u{1f600}", "\u{301}"];
        let wide = (strings(&tokens, 4), strings(&units, 2));
        for (patterns, names) in [ascii, wide] {
            check_pieces(&patterns, &names);
        }
    }

    fn check_pieces(patterns: &[String], names: &[String]) {
        for pattern in patterns.iter().filter(|p| !p.is_empty()) {
            let ast = crate::parse::parse(pattern.as_bytes()).unwrap();
            let nodes = nodes(&ast.body);
            if matches!(nodes[..], [Node::Globstar]) {
                continue;
            }
            let bare = nodes
                .iter()
                .all(|n| matches!(n, Node::AnyChar | Node::Star));
            for (dot, ci) in [(false, false), (true, false), (false, true), (true, true)] {
                let nfa = SegNfa::wild(&nodes, dot, ci);
                let Some(pieces) = Pieces::wild(&nodes, dot, ci) else {
                    panic!("{pattern} has no pieces");
                };
                let at = format!("{pattern} dot={dot} ci={ci}");
                assert_eq!(pieces.dot_protect, nfa.dot_protect, "{at}");
                if !bare {
                    assert_eq!(pieces.any_seg, nfa.any_seg, "{at}");
                }
                assert_eq!(pieces.min_len == u32::MAX, nfa.min_len == u32::MAX, "{at}");
                for name in names {
                    let name = name.as_bytes();
                    assert_eq!(
                        takes(&pieces, name, ci),
                        takes(&nfa, name, ci),
                        "{at} on {:?}",
                        String::from_utf8_lossy(name)
                    );
                }
            }
        }
    }

    #[test]
    fn any_seg_is_found_in_one_pass() {
        let any_seg = |pattern: &str| {
            let ast = crate::parse::parse(pattern.as_bytes()).unwrap();
            let nodes: Vec<&Node> = match &ast.body {
                Node::Concat(nodes) => nodes.iter().collect(),
                node => vec![node],
            };
            SegNfa::wild(&nodes, true, false).any_seg
        };
        let run = |unit: &str, n: usize| unit.repeat(n);
        assert!(!any_seg(&run("{?,}", 100)));
        assert!(any_seg(&(run("{,?}", 100) + "*")));
        assert!(!any_seg("??*"));
        assert!(any_seg("{?,??*}"));
        assert!(!any_seg("{?,???*}"));
        assert!(!any_seg("{?,??*}a"));
        let joined = |stars: usize| format!("{{{},{}*}}", run("{?,}", 80), run("?", stars));
        assert!(any_seg(&joined(60)));
        assert!(!any_seg(&joined(70)));
    }
}
