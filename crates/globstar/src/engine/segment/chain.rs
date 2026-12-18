use std::cmp::Ordering;
use std::ops::Range;

use crate::dir_match::DirMatch;
use crate::engine::bytes::{cmp_folded, fold, is_sep, seg_end, seg_start};

use super::SegmentMatcher;
use super::bits::ByteSketch;
use super::graph::{ACCEPT, Elem, Graph, room};
use super::graph_nfa::AnyNfa;
use super::wild::{Pieces, Pos, Wild, WildKind};

const MAX_TAIL_CHECKS: usize = 4096;

#[derive(Debug, Clone, Default)]
pub(super) struct Paths {
    pub(super) literals: Option<Box<Literals>>,
    pub(super) chains: Box<[Chain]>,
}

#[derive(Debug, Clone)]
pub(super) struct Chain {
    pub(super) nodes: Box<[u32]>,
    pub(super) shape: Shape,
}

#[derive(Debug, Clone)]
pub(super) enum Shape {
    Line(Line),
    Block { g1: u32, g2: u32 },
}

/// `open_from` and `any_from` are 0 on a union member's chain, which
/// `match_dir` never reads.
#[derive(Debug, Clone, Copy)]
pub(super) struct Line {
    g: u32,
    open_from: u32,
    any_from: u32,
}

#[derive(Debug, Clone)]
pub(super) struct Literals {
    bytes: Box<[u8]>,
    bounds: Box<[u32]>,
}

impl Graph {
    pub(super) fn paths(&self, ci: bool) -> Option<Paths> {
        if self.glue.is_some() {
            return None;
        }
        let Some(edges) = &self.edges else {
            return Some(Paths {
                literals: None,
                chains: self.chain_of(None, true).into_iter().collect(),
            });
        };
        let mut wild_paths: Vec<Vec<u32>> = Vec::new();
        let mut wild_weight = 0;
        // Joins weigh nothing, but each path read walks its own: paths that
        // share a long run of them pay for it here.
        let mut joins = 0;
        let mut literal_bytes: Vec<u8> = Vec::new();
        let mut literal_bounds: Vec<u32> = vec![0];
        let mut path: Vec<u32> = Vec::new();
        let mut stack: Vec<(&[u32], usize)> = vec![(edges.succ(self.elems.len()), 0)];
        while let Some((succ, next)) = stack.last_mut() {
            let Some(&id) = succ.get(*next) else {
                stack.pop();
                path.pop();
                continue;
            };
            *next += 1;
            if id == ACCEPT {
                let nodes: Vec<u32> = path
                    .iter()
                    .copied()
                    .filter(|&i| !matches!(self.elems[i as usize], Elem::Join))
                    .collect();
                joins += path.len() - nodes.len();
                let literal = nodes
                    .iter()
                    .all(|&i| matches!(self.elems[i as usize], Elem::Lit(_)));
                if literal {
                    self.literal_path(&nodes, &mut literal_bytes);
                    literal_bounds.push(literal_bytes.len() as u32);
                } else {
                    wild_weight += nodes
                        .iter()
                        .map(|&i| self.elems[i as usize].weight())
                        .sum::<usize>();
                    wild_paths.push(nodes);
                }
                if wild_weight > room(self.weight)
                    || literal_bytes.len() + literal_bounds.len() - 1 > room(self.weight)
                    || joins > 4 * room(self.weight)
                {
                    return None;
                }
                continue;
            }
            path.push(id);
            stack.push((edges.succ(id as usize), 0));
        }
        let lone = wild_paths.len() == 1 && literal_bounds.len() == 1;
        let chains = wild_paths
            .into_iter()
            .map(|p| self.chain_of(Some(p), lone))
            .collect::<Option<_>>()?;
        let literals = (literal_bounds.len() > 1)
            .then(|| Box::new(Literals::new(&literal_bytes, &literal_bounds, ci)));
        Some(Paths { literals, chains })
    }

    fn literal_path(&self, path: &[u32], out: &mut Vec<u8>) {
        for (k, &i) in path.iter().enumerate() {
            if k > 0 {
                out.push(b'/');
            }
            out.extend_from_slice(self.elems[i as usize].as_lit());
        }
    }

    fn chain_of(&self, path: Option<Vec<u32>>, lone: bool) -> Option<Chain> {
        let n = path.as_ref().map_or(self.elems.len(), Vec::len);
        let elem = |i: usize| &self.elems[path.as_ref().map_or(i, |p| p[i] as usize)];
        let mut globstars = (0..n).filter(|&i| elem(i).is_globstar());
        let first_from = |ok: fn(&Elem) -> bool| {
            (0..n).rev().find(|&j| !ok(elem(j))).map_or(0, |j| j + 1) as u32
        };
        let shape = match (globstars.next(), globstars.next(), globstars.next()) {
            (Some(g1), Some(g2), None) if g2 > g1 + 1 => Shape::Block {
                g1: g1 as u32,
                g2: g2 as u32,
            },
            (Some(_), Some(_), _) => return None,
            (g, ..) => Shape::Line(Line {
                g: g.unwrap_or(n) as u32,
                open_from: if lone {
                    first_from(Elem::satisfiable)
                } else {
                    0
                },
                any_from: if lone { first_from(Elem::any_seg) } else { 0 },
            }),
        };
        let nodes = match (path, &shape) {
            (Some(path), _) => path.into_boxed_slice(),
            (None, Shape::Line(_)) => Box::default(),
            (None, Shape::Block { .. }) => (0..n as u32).collect(),
        };
        Some(Chain { nodes, shape })
    }
}

impl Literals {
    fn new(raw: &[u8], raw_bounds: &[u32], ci: bool) -> Self {
        let at = |k: usize| &raw[raw_bounds[k] as usize..raw_bounds[k + 1] as usize];
        let mut order: Vec<usize> = (0..raw_bounds.len() - 1).collect();
        order.sort_unstable_by(|&a, &b| cmp_folded(at(a), at(b), ci));
        order.dedup_by(|&mut a, &mut b| cmp_folded(at(a), at(b), ci) == Ordering::Equal);
        let mut bytes = Vec::with_capacity(raw.len());
        let mut bounds = Vec::with_capacity(order.len() + 1);
        bounds.push(0);
        for k in order {
            bytes.extend_from_slice(at(k));
            bounds.push(bytes.len() as u32);
        }
        Literals {
            bytes: bytes.into_boxed_slice(),
            bounds: bounds.into_boxed_slice(),
        }
    }

    pub(super) fn len(&self) -> usize {
        self.bounds.len() - 1
    }

    fn iter(&self) -> impl Iterator<Item = &[u8]> {
        self.bounds
            .windows(2)
            .map(|w| &self.bytes[w[0] as usize..w[1] as usize])
    }

    pub(super) fn contains(&self, path: &[u8], ci: bool) -> bool {
        let (mut lo, mut hi) = (0usize, self.len());
        while lo < hi {
            let mid = lo + (hi - lo) / 2;
            // One bounds check for the pair: 2% of a set row's call.
            let [start, end] = self.bounds[mid..mid + 2] else {
                unreachable!("mid < len");
            };
            let lit = &self.bytes[start as usize..end as usize];
            match cmp_folded(lit, path, ci) {
                Ordering::Less => lo = mid + 1,
                Ordering::Greater => hi = mid,
                Ordering::Equal => return true,
            }
        }
        false
    }

    pub(super) fn match_dir(&self, dir: &[u8], ci: bool) -> DirMatch {
        let root = dir.is_empty();
        let (mut lo, mut hi) = (0usize, self.len());
        while lo < hi {
            let mid = lo + (hi - lo) / 2;
            if self.cmp_below(mid, dir, ci) == Ordering::Less {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        // `dir/` names `dir` (GLOB_SPEC §15.2), and it is the last of the
        // paths that sort before those below.
        let named = !root && lo > 0 && {
            let lit = self.at(lo - 1);
            lit.len() == dir.len() + 1
                && lit[dir.len()] == b'/'
                && cmp_folded(&lit[..dir.len()], dir, ci) == Ordering::Equal
        };
        let below = root || lo < self.len() && self.cmp_below(lo, dir, ci) == Ordering::Equal;
        DirMatch::new(self.contains(dir, ci) || named, below, false)
    }

    fn at(&self, k: usize) -> &[u8] {
        &self.bytes[self.bounds[k] as usize..self.bounds[k + 1] as usize]
    }

    fn cmp_below(&self, k: usize, dir: &[u8], ci: bool) -> Ordering {
        let lit = self.at(k);
        let n = lit.len().min(dir.len());
        match cmp_folded(&lit[..n], &dir[..n], ci) {
            Ordering::Equal => match lit[n..] {
                [] | [b'/'] => Ordering::Less,
                [b, ..] => b.cmp(&b'/'),
            },
            other => other,
        }
    }
}

trait ChainElems {
    fn len(&self) -> usize;
    fn at(&self, i: usize) -> &Elem;
}

impl ChainElems for &[Elem] {
    #[inline]
    fn len(&self) -> usize {
        <[Elem]>::len(self)
    }
    #[inline]
    fn at(&self, i: usize) -> &Elem {
        &self[i]
    }
}

struct Indexed<'a> {
    nodes: &'a [u32],
    elems: &'a [Elem],
}

impl ChainElems for Indexed<'_> {
    #[inline]
    fn len(&self) -> usize {
        self.nodes.len()
    }
    #[inline]
    fn at(&self, i: usize) -> &Elem {
        &self.elems[self.nodes[i] as usize]
    }
}

impl SegmentMatcher {
    pub(super) fn line_matches(&self, line: &Line, path: &[u8]) -> bool {
        let elems = &&self.elems[..];
        let g = line.g as usize;
        if g == elems.len() {
            return self.fixed_run(elems, 0..g, path, 0);
        }
        self.run(elems, 0..g, path, 0)
            .is_some_and(|mid_start| self.tail_and_globstar(elems, g, path, mid_start))
    }

    pub(super) fn chain_matches(&self, chain: &Chain, path: &[u8]) -> bool {
        let elems = &Indexed {
            nodes: &chain.nodes,
            elems: &self.elems,
        };
        match &chain.shape {
            Shape::Line(line) if line.g as usize == elems.len() => {
                self.fixed_run(elems, 0..elems.len(), path, 0)
            }
            Shape::Line(line) => {
                let g = line.g as usize;
                self.run(elems, 0..g, path, 0)
                    .is_some_and(|mid_start| self.tail_and_globstar(elems, g, path, mid_start))
            }
            Shape::Block { g1, g2 } => {
                let (g1, g2) = (*g1 as usize, *g2 as usize);
                let Some(mid_start) = self.run(elems, 0..g1, path, 0) else {
                    return false;
                };
                let Some(split) = self.tail_split(elems, g2, path, mid_start) else {
                    return false;
                };
                self.block_between(elems, g1, g2, path, mid_start, split)
            }
        }
    }

    #[inline(always)]
    fn consume_at<E: ChainElems>(
        &self,
        elems: &E,
        i: usize,
        path: &[u8],
        pos: usize,
        last: bool,
    ) -> Option<usize> {
        let (end, taken) = match elems.at(i) {
            Elem::Lit(lit) => {
                let end = pos + lit.len();
                let bounded = if last {
                    end == path.len()
                } else {
                    end < path.len() && is_sep(path[end])
                };
                (end, bounded && self.affix_eq(lit, &path[pos..end]))
            }
            Elem::Wild(w) => {
                let end = seg_end(path, pos);
                let bounded = (end == path.len()) == last;
                (end, bounded && self.wild_consumes(w, &path[pos..end]))
            }
            _ => return None,
        };
        taken.then_some(end)
    }

    #[inline(always)]
    fn elem_consumes(&self, e: &Elem, seg: &[u8]) -> bool {
        match e {
            Elem::Lit(lit) => self.lit_eq(lit, seg),
            Elem::Wild(w) => self.wild_consumes(w, seg),
            _ => false,
        }
    }

    #[inline]
    fn run<E: ChainElems>(
        &self,
        elems: &E,
        range: Range<usize>,
        path: &[u8],
        mut pos: usize,
    ) -> Option<usize> {
        for i in range {
            pos = self.consume_at(elems, i, path, pos, false)? + 1;
        }
        Some(pos)
    }

    fn fixed_run<E: ChainElems>(
        &self,
        elems: &E,
        range: Range<usize>,
        path: &[u8],
        pos: usize,
    ) -> bool {
        let last = range.end - 1;
        self.run(elems, range.start..last, path, pos)
            .is_some_and(|pos| self.consume_at(elems, last, path, pos, true).is_some())
    }

    #[inline(always)]
    fn tail_split<E: ChainElems>(
        &self,
        elems: &E,
        g: usize,
        path: &[u8],
        mid_start: usize,
    ) -> Option<usize> {
        let n = elems.len();
        let mut split = path.len() + 1;
        let mut end = path.len();
        for j in (g + 1..n).rev() {
            let s = seg_start(path, end);
            if s < mid_start || !self.elem_consumes(elems.at(j), &path[s..end]) {
                return None;
            }
            split = s;
            if j > g + 1 {
                if s == 0 {
                    return None;
                }
                end = s - 1;
            }
        }
        Some(split)
    }

    fn tail_and_globstar<E: ChainElems>(
        &self,
        elems: &E,
        g: usize,
        path: &[u8],
        mid_start: usize,
    ) -> bool {
        self.tail_split(elems, g, path, mid_start)
            .is_some_and(|split| self.absorbs(elems.at(g), path, mid_start, split, None))
    }

    fn block_between<E: ChainElems>(
        &self,
        elems: &E,
        g1: usize,
        g2: usize,
        path: &[u8],
        mid_start: usize,
        split: usize,
    ) -> bool {
        if split == mid_start {
            return false;
        }
        let mid_end = split - 1;
        let mut dot_at = 0;
        let mut pos = mid_start;
        loop {
            let end = seg_end(path, pos);
            if let Some(block_end) = self.block_from(elems, g1 + 1..g2, path, pos..end, mid_end) {
                let from = block_end + 1;
                if dot_at < from {
                    dot_at = self.first_dot(path, from, mid_end);
                }
                if self.absorbs(elems.at(g2), path, from, split, Some(dot_at)) {
                    return true;
                }
            }
            if end >= mid_end || (!self.dot && path[pos..end].starts_with(b".")) {
                return false;
            }
            pos = end + 1;
        }
    }

    #[inline(always)]
    fn block_from<E: ChainElems>(
        &self,
        elems: &E,
        block: Range<usize>,
        path: &[u8],
        seg: Range<usize>,
        mid_end: usize,
    ) -> Option<usize> {
        let (from, to) = (block.start, block.end);
        let end = seg.end;
        if !self.elem_consumes(elems.at(from), &path[seg]) {
            return None;
        }
        if to - from == 1 {
            return Some(end);
        }
        if end >= mid_end {
            return None;
        }
        let pos = self.run(elems, from + 1..to - 1, path, end + 1)?;
        self.consume_at(elems, to - 1, path, pos, false)
            .filter(|&end| end <= mid_end)
    }

    #[inline(always)]
    fn absorbs(
        &self,
        kind: &Elem,
        path: &[u8],
        from: usize,
        split: usize,
        dot_at: Option<usize>,
    ) -> bool {
        if split == from {
            return matches!(kind, Elem::G0);
        }
        let to = split - 1;
        self.dot || dot_at.unwrap_or_else(|| self.first_dot(path, from, to)) >= to
    }

    fn first_dot(&self, path: &[u8], from: usize, to: usize) -> usize {
        if self.dot {
            return usize::MAX;
        }
        if from < to && path[from] == b'.' {
            return from;
        }
        (from..to)
            .find(|&i| is_sep(path[i]) && i + 1 < to && path[i + 1] == b'.')
            .map_or(usize::MAX, |i| i + 1)
    }

    pub(super) fn chain_dir(&self, line: &Line, dir: &[u8]) -> DirMatch {
        let elems = &&self.elems[..];
        let n = elems.len();
        let g = line.g as usize;
        let open_from = line.open_from as usize;
        let any_from = line.any_from as usize;
        let names_from = self.names_from as usize;
        let tail_len = n - g - usize::from(g < n);
        let open = |i: usize| i >= open_from;
        let tail_any = n - tail_len >= any_from;
        if dir.is_empty() {
            let all = self.dot && g == 0 && tail_len <= 1 && tail_any;
            return DirMatch::new(self.is_match(dir), true, all);
        }
        let mut mid_start = 0;
        for i in 0..g {
            match self.consume_at(elems, i, dir, mid_start, false) {
                Some(end) => mid_start = end + 1,
                None if self.consume_at(elems, i, dir, mid_start, true).is_some() => {
                    let k = i + 1;
                    let all = self.dot && g < n && k == g && tail_len <= 1 && tail_any;
                    // `d/` alone is `d`, not below it (GLOB_SPEC §15.2).
                    let below = k + 1 < n || k < n && !elems.at(k).is_empty_lit();
                    return DirMatch::new(k >= names_from, below && open(k), all);
                }
                None => return DirMatch::Pruned,
            }
        }
        if g == n {
            return DirMatch::Pruned;
        }
        let kind = elems.at(g);
        // Written out, not through `tail_and_globstar`, so that
        // `line_matches` stays its one caller on a lone line and keeps it
        // inline.
        let exact = self
            .tail_split(elems, g, dir, mid_start)
            .is_some_and(|split| self.absorbs(kind, dir, mid_start, split, None));
        let globstar_alive = self.absorbs(kind, dir, mid_start, dir.len() + 1, None);
        // `d/` matches when the last element takes its empty name.
        let matches = exact
            || tail_len > 0
                && names_from < n
                && self
                    .tail_split(&&elems[..n - 1], g, dir, mid_start)
                    .is_some_and(|split| self.absorbs(kind, dir, mid_start, split, None));
        let mut prefix = globstar_alive && open(g + 1);
        let mut all = self.dot && globstar_alive && tail_any;
        if (!prefix || all) && tail_len > 1 {
            (prefix, all) = self.tail_tokens(line, dir, mid_start, prefix, all);
        }
        DirMatch::new(matches, prefix, all)
    }

    #[inline(never)]
    fn tail_tokens(
        &self,
        line: &Line,
        dir: &[u8],
        mid_start: usize,
        mut prefix: bool,
        mut all: bool,
    ) -> (bool, bool) {
        let elems = &&self.elems[..];
        let n = elems.len();
        let g = line.g as usize;
        let open_from = line.open_from as usize;
        let tail_len = n - g - 1;
        let below_end = n - usize::from(elems.at(n - 1).is_empty_lit());
        let kind = elems.at(g);
        let dot_at = Some(self.first_dot(dir, mid_start, dir.len()));
        let mut checks = MAX_TAIL_CHECKS;
        let mut end = dir.len();
        for j in 1..tail_len {
            if checks < j {
                return (true, false);
            }
            checks -= j;
            let start = seg_start(dir, end);
            let alive = self.absorbs(kind, dir, mid_start, start, dot_at)
                && self.fixed_run(elems, g + 1..g + 1 + j, dir, start);
            prefix |= alive && g + 1 + j >= open_from && g + 1 + j < below_end;
            all &= alive;
            if start == mid_start {
                all &= j + 1 == tail_len;
                break;
            }
            if prefix && !all {
                break;
            }
            end = start - 1;
        }
        (prefix, all)
    }
}

pub(super) const MAX_CHAINS: usize = 64;

const LINEAR_CHAINS: usize = 10;

const CROWDED: usize = 4;

const NO_HEAD: u8 = 0;

#[derive(Debug, Clone, Copy)]
pub(super) struct Gate {
    last: ByteSketch,
    head: u8,
}

impl Chain {
    pub(super) fn gate(&self, elems: &[Elem], ci: bool) -> Gate {
        let first = self.nodes[0] as usize;
        let last = self.nodes[self.nodes.len() - 1] as usize;
        let last = match &elems[last] {
            Elem::Lit(lit) => ByteSketch::of_last_bytes(std::iter::once(&lit[..]), ci),
            Elem::Wild(w) => match &w.kind {
                WildKind::Affix(affix) => {
                    ByteSketch::of_last_bytes(std::iter::once(affix.parts().1), ci)
                }
                WildKind::Suffixes(set) => set.last,
                WildKind::Pieces(_) | WildKind::Generic(_) => ByteSketch::ALL,
            },
            _ => ByteSketch::ALL,
        };
        let head = match &elems[first] {
            Elem::Lit(lit) => lit.first().map_or(NO_HEAD, |&b| fold(b, ci)),
            _ => NO_HEAD,
        };
        Gate { last, head }
    }
}

impl SegmentMatcher {
    /// Out of line: keeps `is_match` small for the other matchers.
    #[inline(never)]
    pub(super) fn any_chain_matches(&self, gates: &[Gate], paths: &Paths, path: &[u8]) -> bool {
        let literals = paths.literals.as_deref();
        if literals.is_some_and(|set| set.contains(path, self.case_insensitive)) {
            return true;
        }
        let first = path
            .first()
            .map_or(NO_HEAD, |&b| fold(b, self.case_insensitive));
        let mut last_start = None;
        paths.chains.iter().zip(gates).any(|(chain, gate)| {
            gate.last.may_end(path)
                && (gate.head == NO_HEAD || gate.head == first)
                && self.ends_like(chain, path, &mut last_start)
                && self.chain_matches(chain, path)
        })
    }

    #[inline]
    fn ends_like(&self, chain: &Chain, path: &[u8], last_start: &mut Option<usize>) -> bool {
        let last = chain.nodes[chain.nodes.len() - 1] as usize;
        let kind = match &self.elems[last] {
            Elem::Lit(lit) => return self.tail_is(path, lit),
            Elem::Wild(w) => &w.kind,
            _ => return true,
        };
        match kind {
            WildKind::Affix(affix) => match affix.parts() {
                (_, suffix) if !suffix.is_empty() => self.tail_is(path, suffix),
                (prefix, _) => {
                    let start = *last_start.get_or_insert_with(|| seg_start(path, path.len()));
                    path.len() - start >= prefix.len()
                        && self.affix_eq(prefix, &path[start..start + prefix.len()])
                }
            },
            WildKind::Suffixes(_) | WildKind::Pieces(_) | WildKind::Generic(_) => true,
        }
    }

    #[inline]
    fn tail_is(&self, path: &[u8], suffix: &[u8]) -> bool {
        path.len() >= suffix.len() && self.affix_eq(suffix, &path[path.len() - suffix.len()..])
    }
}

const MAX_KEY_PRODUCT: usize = 64;

const KEY_BYTES: usize = 4;

const BASE: u32 = 0x0100_0193;

const MAX_INFIX: usize = 16;

const LOOKUPS: usize = 1 + 2 * KEY_BYTES;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Exact,
    Suffix,
    Prefix,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Key {
    len: usize,
    back: u32,
    front: u32,
    whole: u32,
    pow: u32,
}

#[derive(Debug)]
enum SegKeys {
    Lit(Key),
    Strings(Vec<(Kind, Key)>),
    Infix(Box<[u8]>),
}

#[derive(Default)]
struct KeyScratch {
    suffixes: Vec<Key>,
    prefixes: Vec<Key>,
    exact: Vec<Key>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Role {
    Last = 0,
    First = 1,
    Inner = 2,
}

/// Chains filed by a literal anywhere in a segment, sorted by literal. A
/// byte of the segment that starts none (`first`, in either case under
/// `ci`) is passed over, and one that does is compared only with the
/// literals that start with it; none starts closer to the end than the
/// shortest is long.
#[derive(Debug, Clone)]
struct Infixes {
    lits: Box<[(Box<[u8]>, u32)]>,
    first: [u64; 4],
    shortest: usize,
}

#[derive(Debug, Clone, Default)]
struct Tables {
    searched: [Option<Infixes>; 3],
    crowds: Box<[(u64, Infixes)]>,
    /// Per role, the lookups that have a crowded key.
    crowded: [u16; 3],
}

#[derive(Debug, Clone)]
pub(super) struct ChainIndex {
    slots: Box<[u32]>,
    shift: u32,
    id_bits: u32,
    lookups: [u16; 3],
    sketch: [[u64; LOOKUPS]; 3],
    tables: Option<Box<Tables>>,
    rest: Box<[u32]>,
}

impl Chain {
    fn anchors(&self) -> impl Iterator<Item = (Role, u32)> + '_ {
        let n = self.nodes.len();
        let (g1, g2) = match self.shape {
            Shape::Line(line) => (line.g as usize, line.g as usize),
            Shape::Block { g1, g2 } => (g1 as usize, g2 as usize),
        };
        let last = (g2 + 1 != n).then(|| (Role::Last, self.nodes[n - 1]));
        let first = (g1 > 0).then(|| (Role::First, self.nodes[0]));
        let inner = (g2 > g1).then(|| (Role::Inner, self.nodes[g1 + 1]));
        last.into_iter().chain(first).chain(inner)
    }
}

impl SegmentMatcher {
    #[inline(never)]
    pub(super) fn indexed_chain_matches(
        &self,
        index: &ChainIndex,
        paths: &Paths,
        nfa: &AnyNfa,
        path: &[u8],
    ) -> bool {
        let ci = self.case_insensitive;
        let matches = |id| match paths.literals.as_deref() {
            None => self.chain_matches(&paths.chains[id], path),
            Some(set) if id == 0 => set.contains(path, ci),
            Some(_) => self.chain_matches(&paths.chains[id - 1], path),
        };
        index.any(path, ci, matches, || nfa.is_match(self, path))
    }
}

impl Key {
    const EMPTY: Key = Key {
        len: 0,
        back: 0,
        front: 0,
        whole: 0,
        pow: 1,
    };

    fn of(bytes: &[u8], ci: bool) -> Key {
        Key {
            len: bytes.len(),
            back: pack(bytes.iter().rev().copied(), ci),
            front: pack(bytes.iter().copied(), ci),
            whole: whole_of(bytes, ci),
            pow: BASE.wrapping_pow(bytes.len() as u32),
        }
    }

    fn then(self, next: Key) -> Key {
        let back = if next.len >= KEY_BYTES {
            next.back
        } else {
            next.back | self.back << (8 * next.len)
        };
        let front = if self.len >= KEY_BYTES {
            self.front
        } else {
            self.front | next.front << (8 * self.len)
        };
        Key {
            len: self.len + next.len,
            back,
            front,
            whole: self.whole.wrapping_mul(next.pow).wrapping_add(next.whole),
            pow: self.pow.wrapping_mul(next.pow),
        }
    }
}

fn keys_of(w: &Wild, ci: bool, k: &mut KeyScratch) -> Option<SegKeys> {
    let KeyScratch {
        suffixes,
        prefixes,
        exact,
    } = k;
    suffixes.clear();
    prefixes.clear();
    exact.clear();
    let fixed = !w.variable;
    match &w.kind {
        WildKind::Affix(affix) => {
            let (p, s) = affix.parts();
            prefixes.push(Key::of(p, ci));
            suffixes.push(Key::of(s, ci));
        }
        WildKind::Suffixes(set) => {
            let p = Key::of(set.prefix(), ci);
            prefixes.push(p);
            if !set.has_empty() {
                suffixes.extend(set.iter().map(|s| Key::of(s, ci)));
                if fixed && w.min_len as usize == p.len {
                    exact.extend(suffixes.iter().map(|&s| p.then(s)));
                }
            }
        }
        WildKind::Pieces(p) => {
            let whole = piece_keys(p, true, ci, suffixes);
            piece_keys(p, false, ci, prefixes);
            if fixed && whole {
                exact.extend_from_slice(suffixes);
            }
        }
        WildKind::Generic(_) => return None,
    }
    if !exact.is_empty() {
        return Some(strings(Kind::Exact, exact));
    }
    let shortest = |keys: &[Key]| keys.iter().map(|k| k.len).min().unwrap_or(0);
    match (shortest(suffixes), shortest(prefixes)) {
        (0, 0) => infix_of(w, None, ci).map(SegKeys::Infix),
        (s, p) if p >= s => Some(strings(Kind::Prefix, prefixes)),
        _ => Some(strings(Kind::Suffix, suffixes)),
    }
}

fn strings(kind: Kind, keys: &[Key]) -> SegKeys {
    SegKeys::Strings(keys.iter().map(|&k| (kind, k)).collect())
}

/// A literal the segment holds, by its first 16 bytes, folded under `ci`:
/// with no key, its longest run of bytes; else one the keys of kind `read`
/// do not read, the other end or the longest run outside the piece they
/// read. An exact key reads every byte.
fn infix_of(w: &Wild, read: Option<Kind>, ci: bool) -> Option<Box<[u8]>> {
    let run = match (&w.kind, read) {
        (_, Some(Kind::Exact)) => return None,
        (WildKind::Affix(affix), _) => {
            let (p, s) = affix.parts();
            if read == Some(Kind::Suffix) { p } else { s }.to_vec()
        }
        (WildKind::Suffixes(set), Some(Kind::Suffix)) => set.prefix().to_vec(),
        (WildKind::Pieces(p), Some(Kind::Prefix)) => longest_literal(p, 1..p.count()),
        (WildKind::Pieces(p), Some(Kind::Suffix)) => longest_literal(p, 0..p.count() - 1),
        (WildKind::Pieces(p), None) => longest_literal(p, 0..p.count()),
        _ => return None,
    };
    (!run.is_empty()).then(|| {
        run.into_iter()
            .take(MAX_INFIX)
            .map(|b| fold(b, ci))
            .collect()
    })
}

fn piece_keys(p: &Pieces, back: bool, ci: bool, out: &mut Vec<Key>) -> bool {
    let piece = p.piece(if back { p.count() - 1 } else { 0 });
    let join = |key: Key, next: Key| if back { next.then(key) } else { key.then(next) };
    out.clear();
    out.push(Key::EMPTY);
    for k in 0..piece.len() {
        match piece[if back { piece.len() - 1 - k } else { k }] {
            Pos::Byte(b) => {
                let key = Key::of(&[b], ci);
                for o in out.iter_mut() {
                    *o = join(*o, key);
                }
            }
            Pos::Any => return false,
            Pos::Class(c) => {
                let set = p.class(c);
                if set.is_wide() {
                    return false;
                }
                let mut members = [0u8; MAX_KEY_PRODUCT];
                let mut n = 0;
                for b in set.iter().filter(|b| !(ci && b.is_ascii_uppercase())) {
                    if n == MAX_KEY_PRODUCT {
                        return false;
                    }
                    members[n] = b;
                    n += 1;
                }
                if out.len() * n > MAX_KEY_PRODUCT {
                    return false;
                }
                let keys = std::mem::take(out);
                for o in keys {
                    out.extend(members[..n].iter().map(|&b| join(o, Key::of(&[b], ci))));
                }
            }
        }
    }
    true
}

fn longest_literal(p: &Pieces, pieces: Range<usize>) -> Vec<u8> {
    let mut best: &[Pos] = &[];
    for k in pieces {
        for run in p.piece(k).split(|p| !matches!(p, Pos::Byte(_))) {
            if run.len() > best.len() {
                best = run;
            }
        }
    }
    best.iter()
        .map(|p| match p {
            Pos::Byte(b) => *b,
            _ => unreachable!("a run of bytes"),
        })
        .collect()
}

impl ChainIndex {
    pub(super) fn new(
        literals: Option<&Literals>,
        chains: &[Chain],
        graph: &Graph,
        ci: bool,
    ) -> Option<Box<Self>> {
        let elems = &graph.elems;
        let mut scratch = KeyScratch::default();
        if chains.len() <= LINEAR_CHAINS {
            return None;
        }
        let first_chain = usize::from(literals.is_some());
        let ids = chains.len() + first_chain;
        let mut index = ChainIndex {
            slots: Box::default(),
            shift: 0,
            id_bits: if ids > MAX_CHAINS {
                usize::BITS - ids.leading_zeros()
            } else {
                6
            },
            lookups: [0; 3],
            sketch: [[0; LOOKUPS]; 3],
            tables: None,
            rest: Box::default(),
        };
        let mut entries = Vec::new();
        let mut searched: [Vec<(Box<[u8]>, u32)>; 3] = Default::default();
        // The element and the kind of key that filed each chain.
        let mut filed_by: Vec<Option<(u32, Kind)>> = vec![None; ids];
        let mut rest = Vec::new();
        if let Some(set) = literals {
            for path in set.iter() {
                let first = path.split(|&b| b == b'/').next().unwrap_or_default();
                index.file(
                    Role::First,
                    Kind::Exact,
                    Key::of(first, ci),
                    0,
                    &mut entries,
                );
            }
        }
        let mut read = |node: u32| match &elems[node as usize] {
            Elem::Lit(lit) if !lit.is_empty() => Some(SegKeys::Lit(Key::of(lit, ci))),
            Elem::Wild(w) => keys_of(w, ci, &mut scratch),
            _ => None,
        };
        let mut slot = vec![u32::MAX; elems.len()];
        let mut keys: Vec<Option<SegKeys>> = Vec::with_capacity(chains.len());
        for (c, chain) in chains.iter().enumerate() {
            let id = c + first_chain;
            let mut filed = false;
            let mut infix = None;
            for (role, node) in chain.anchors() {
                let at = &mut slot[node as usize];
                if *at == u32::MAX {
                    *at = keys.len() as u32;
                    keys.push(read(node));
                }
                match &keys[*at as usize] {
                    Some(SegKeys::Lit(key)) => {
                        index.file(role, Kind::Exact, *key, id, &mut entries);
                        filed = true;
                    }
                    Some(SegKeys::Strings(strings)) => {
                        for &(kind, key) in strings.iter() {
                            index.file(role, kind, key, id, &mut entries);
                        }
                        filed_by[id] = Some((node, strings[0].0));
                        filed = true;
                    }
                    Some(SegKeys::Infix(lit)) => {
                        infix.get_or_insert((role, lit.clone()));
                    }
                    None => {}
                }
                if filed {
                    break;
                }
            }
            // A literal to search for is a weaker key than one to look up,
            // so it files the chain only when no anchor gives the latter.
            match infix {
                _ if filed => {}
                Some((role, lit)) => searched[role as usize].push((lit, id as u32)),
                None => rest.push(id as u32),
            }
            if entries.len() > room(graph.weight) {
                return None;
            }
        }
        entries.sort_unstable();
        entries.dedup();
        // A key many chains share picks them all on each hit, so those of
        // them with a literal the key does not read are filed under the key
        // by that literal instead: a segment the key hits is searched for it.
        let alt = |c: u32| {
            let (node, kind) = filed_by[c as usize]?;
            let Elem::Wild(w) = &elems[node as usize] else {
                return None;
            };
            // One byte is in most names, so it would not split the key.
            infix_of(w, Some(kind), ci).filter(|lit| lit.len() > 1)
        };
        let mut tables = Tables::default();
        let mut crowds = Vec::new();
        let mut gone = Vec::new();
        for group in entries.chunk_by(|a, b| a.0 == b.0) {
            if group.len() <= CROWDED {
                continue;
            }
            let moved: Vec<_> = group
                .iter()
                .filter_map(|&(_, c)| Some((alt(c)?, c)))
                .collect();
            if moved.is_empty() {
                continue;
            }
            let key = group[0].0;
            gone.extend(moved.iter().map(|&(_, c)| (key, c)));
            // The role and the lookup, where `lookup_key` puts them.
            tables.crowded[(key >> 48) as usize] |= 1 << (key >> 40 & 0xff);
            crowds.push((key, Infixes::new(moved, ci)));
        }
        if !gone.is_empty() {
            // `gone` is in the entries' order.
            let mut gone = gone.iter().peekable();
            entries.retain(|e| gone.next_if_eq(&e).is_none());
        }
        if index.id_bits > 6 {
            if rest.len() > MAX_CHAINS {
                return None;
            }
            let nfa = (1 << index.id_bits) - 1;
            for group in entries.chunk_by_mut(|a, b| a.0 == b.0) {
                if group.len() > MAX_CHAINS {
                    group.fill((group[0].0, nfa));
                }
            }
            entries.dedup();
        }
        let bits = (2 * entries.len())
            .next_power_of_two()
            .trailing_zeros()
            .max(1);
        index.shift = 64 - bits;
        let mut slots = vec![0u32; 1 << bits];
        let last = slots.len() - 1;
        for (key, c) in entries {
            let (mut at, tag) = index.hash(key);
            while slots[at] != 0 {
                at = (at + 1) & last;
            }
            slots[at] = tag | c;
        }
        index.slots = slots.into_boxed_slice();
        if !crowds.is_empty() || searched.iter().any(|list| !list.is_empty()) {
            tables.crowds = crowds.into_boxed_slice();
            tables.searched =
                searched.map(|list| (!list.is_empty()).then(|| Infixes::new(list, ci)));
            index.tables = Some(Box::new(tables));
        }
        index.rest = rest.into_boxed_slice();
        Some(Box::new(index))
    }

    fn file(&mut self, role: Role, kind: Kind, key: Key, c: usize, entries: &mut Vec<(u64, u32)>) {
        let short = key.len.min(KEY_BYTES);
        let (lookup, len, outer, compared) = match kind {
            Kind::Exact => (
                0,
                key.len,
                key.back,
                self.exact(key.back, key.len, || key.whole),
            ),
            Kind::Suffix => (short, 0, key.back, key.back & mask(short)),
            Kind::Prefix => (KEY_BYTES + short, 0, key.front, key.front & mask(short)),
        };
        let r = role as usize;
        self.lookups[r] |= 1 << lookup;
        self.sketch[r][lookup] |= 1 << (outer & 63);
        entries.push((lookup_key(role, lookup, len, compared), c as u32));
    }

    #[inline]
    fn exact(&self, back: u32, len: usize, whole: impl FnOnce() -> u32) -> u32 {
        if self.id_bits > 6 {
            whole()
        } else {
            back & mask(len)
        }
    }

    fn hash(&self, key: u64) -> (usize, u32) {
        let h = key.wrapping_mul(0x9e37_79b9_7f4a_7c15);
        let tag = ((h >> 8) as u32 | 1 << (31 - self.id_bits)) << self.id_bits;
        ((h >> self.shift) as usize, tag)
    }

    fn any(
        &self,
        path: &[u8],
        ci: bool,
        mut matches: impl FnMut(usize) -> bool,
        nfa: impl FnOnce() -> bool,
    ) -> bool {
        if self.id_bits > 6 {
            return self.any_of_many(path, ci, matches, nfa);
        }
        let mut tried = 0u64;
        macro_rules! try_picked {
            ($picked:expr) => {
                let mut todo = $picked & !tried;
                tried |= todo;
                while todo != 0 {
                    let c = todo.trailing_zeros() as usize;
                    todo &= todo - 1;
                    if matches(c) {
                        return true;
                    }
                }
            };
        }
        let last_start = seg_start(path, path.len());
        let last = &path[last_start..];
        let mut picked = 0u64;
        self.probe(Role::Last, last, ci, |c| picked |= 1 << c);
        if let Some(tables) = &self.tables {
            tables.search(path, last_start, ci, |c| picked |= 1 << c);
        }
        try_picked!(picked);
        if self.lookups[Role::First as usize] != 0 {
            let mut picked = 0u64;
            self.probe(Role::First, &path[..seg_end(path, 0)], ci, |c| {
                picked |= 1 << c
            });
            try_picked!(picked);
        }
        if self.lookups[Role::Inner as usize] != 0 {
            let mut start = 0;
            while start < last_start {
                let end = seg_end(path, start);
                let mut picked = 0u64;
                self.probe(Role::Inner, &path[start..end], ci, |c| picked |= 1 << c);
                try_picked!(picked);
                start = end + 1;
            }
        }
        self.rest.iter().any(|&c| matches(c as usize))
    }

    fn any_of_many(
        &self,
        path: &[u8],
        ci: bool,
        mut matches: impl FnMut(usize) -> bool,
        nfa: impl FnOnce() -> bool,
    ) -> bool {
        let nfa_id = (1 << self.id_bits) - 1;
        let mut nfa_picked = false;
        let mut try_picked = |picked: &mut Vec<u32>| {
            picked.sort_unstable();
            picked.dedup();
            nfa_picked |= picked.last() == Some(&nfa_id);
            let hit = picked.iter().any(|&c| c != nfa_id && matches(c as usize));
            picked.clear();
            hit
        };
        let mut picked = Vec::new();
        let last_start = seg_start(path, path.len());
        let last = &path[last_start..];
        self.probe(Role::Last, last, ci, |c| picked.push(c));
        if let Some(tables) = &self.tables {
            tables.search(path, last_start, ci, |c| {
                picked.push(c);
                if picked.len() > 2 << self.id_bits {
                    drop_repeats(&mut picked, 1 << self.id_bits);
                }
            });
        }
        if try_picked(&mut picked) {
            return true;
        }
        if self.lookups[Role::First as usize] != 0 {
            self.probe(Role::First, &path[..seg_end(path, 0)], ci, |c| {
                picked.push(c)
            });
            if try_picked(&mut picked) {
                return true;
            }
        }
        if self.lookups[Role::Inner as usize] != 0 {
            let mut start = 0;
            while start < last_start {
                let end = seg_end(path, start);
                self.probe(Role::Inner, &path[start..end], ci, |c| picked.push(c));
                if picked.len() > 2 << self.id_bits {
                    drop_repeats(&mut picked, 1 << self.id_bits);
                }
                start = end + 1;
            }
        }
        picked.extend_from_slice(&self.rest);
        try_picked(&mut picked) || nfa_picked && nfa()
    }

    #[inline]
    fn probe(&self, role: Role, seg: &[u8], ci: bool, mut pick: impl FnMut(u32)) {
        let r = role as usize;
        let n = seg.len();
        let mut todo = self.lookups[r];
        let back = pack(seg.iter().rev().copied(), ci);
        let front = if todo >> (KEY_BYTES + 1) != 0 {
            pack(seg.iter().copied(), ci)
        } else {
            0
        };
        let ids = (1 << self.id_bits) - 1;
        while todo != 0 {
            let lookup = todo.trailing_zeros() as usize;
            todo &= todo - 1;
            let (compared, outer) = if lookup == 0 {
                (n, back)
            } else if lookup <= KEY_BYTES {
                (lookup, back)
            } else {
                (lookup - KEY_BYTES, front)
            };
            if compared > n || self.sketch[r][lookup] & 1 << (outer & 63) == 0 {
                continue;
            }
            let key = if lookup == 0 {
                lookup_key(role, 0, n, self.exact(back, n, || whole_of(seg, ci)))
            } else {
                lookup_key(role, lookup, 0, outer & mask(compared))
            };
            let (mut at, tag) = self.hash(key);
            let last = self.slots.len() - 1;
            loop {
                let slot = self.slots[at];
                if slot == 0 {
                    break;
                }
                if slot & !ids == tag {
                    pick(slot & ids);
                }
                at = (at + 1) & last;
            }
        }
    }
}

impl Tables {
    // Out of line: keeps the walks small for the unions without tables.
    #[inline(never)]
    fn search(&self, path: &[u8], last_start: usize, ci: bool, mut pick: impl FnMut(u32)) {
        let mut look = |role: Role, seg: &[u8]| {
            let r = role as usize;
            if let Some(table) = &self.searched[r] {
                table.probe(seg, ci, &mut pick);
            }
            // A crowded key is a suffix or a prefix, never a whole segment.
            let mut todo = self.crowded[r];
            while todo != 0 {
                let lookup = todo.trailing_zeros() as usize;
                todo &= todo - 1;
                let (len, outer) = if lookup <= KEY_BYTES {
                    (lookup, pack(seg.iter().rev().copied(), ci))
                } else {
                    (lookup - KEY_BYTES, pack(seg.iter().copied(), ci))
                };
                let key = lookup_key(role, lookup, 0, outer & mask(len));
                if len <= seg.len()
                    && let Ok(t) = self.crowds.binary_search_by_key(&key, |&(k, _)| k)
                {
                    self.crowds[t].1.probe(seg, ci, &mut pick);
                }
            }
        };
        let reads =
            |role: Role| self.searched[role as usize].is_some() || self.crowded[role as usize] != 0;
        look(Role::Last, &path[last_start..]);
        if reads(Role::First) {
            look(Role::First, &path[..seg_end(path, 0)]);
        }
        if reads(Role::Inner) {
            let mut start = 0;
            while start < last_start {
                let end = seg_end(path, start);
                look(Role::Inner, &path[start..end]);
                start = end + 1;
            }
        }
    }
}

impl Infixes {
    fn probe(&self, seg: &[u8], ci: bool, pick: &mut impl FnMut(u32)) {
        let starts = (seg.len() + 1).saturating_sub(self.shortest);
        for (i, &raw) in seg[..starts].iter().enumerate() {
            if self.first[usize::from(raw >> 6)] & 1 << (raw & 63) == 0 {
                continue;
            }
            let (b, at) = (fold(raw, ci), &seg[i..]);
            let from = self.lits.partition_point(|(lit, _)| lit[0] < b);
            for (lit, c) in self.lits[from..].iter().take_while(|(lit, _)| lit[0] == b) {
                if at.len() >= lit.len() && at.iter().zip(&lit[..]).all(|(&a, &l)| fold(a, ci) == l)
                {
                    pick(*c);
                }
            }
        }
    }

    fn new(mut lits: Vec<(Box<[u8]>, u32)>, ci: bool) -> Self {
        lits.sort_unstable();
        let mut first = [0u64; 4];
        let mut add = |b: u8| first[usize::from(b >> 6)] |= 1 << (b & 63);
        for (lit, _) in &lits {
            add(lit[0]);
            if ci {
                add(lit[0].to_ascii_uppercase());
            }
        }
        let shortest = lits.iter().map(|(lit, _)| lit.len()).min().unwrap_or(1);
        Infixes {
            lits: lits.into_boxed_slice(),
            first,
            shortest,
        }
    }
}

#[cold]
fn drop_repeats(picked: &mut Vec<u32>, ids: usize) {
    let mut seen = vec![false; ids];
    picked.retain(|&c| !std::mem::replace(&mut seen[c as usize], true));
}

fn lookup_key(role: Role, lookup: usize, len: usize, compared: u32) -> u64 {
    (role as u64) << 48 | (lookup as u64) << 40 | (len.min(255) as u64) << 32 | u64::from(compared)
}

fn whole_of(bytes: &[u8], ci: bool) -> u32 {
    bytes.iter().fold(0, |h: u32, &b| {
        h.wrapping_mul(BASE).wrapping_add(u32::from(fold(b, ci)))
    })
}

fn pack(bytes: impl Iterator<Item = u8>, ci: bool) -> u32 {
    let mut w = 0;
    for (i, b) in bytes.take(KEY_BYTES).enumerate() {
        w |= u32::from(fold(b, ci)) << (8 * i);
    }
    w
}

fn mask(len: usize) -> u32 {
    if len >= KEY_BYTES {
        u32::MAX
    } else {
        (1 << (8 * len)) - 1
    }
}
