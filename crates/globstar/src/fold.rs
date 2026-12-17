//! Case folding past ASCII for `case_insensitive`. The engines fold ASCII
//! letters themselves, and a letter past ASCII that has other cases is
//! spelled out as a class of all its cases when the pattern is compiled, so
//! a path is matched as it is. Two characters are cases of each other when
//! the simple case folding of Unicode maps them to the same character, in
//! every locale, except that a character past ASCII is never a case of an
//! ASCII one: the Kelvin sign stays apart from `k`.

use crate::engine::segment::bits::merge;
use crate::fold_table::RUNS;
use crate::parse::ast::{CharClass, Node};

/// The runs that hold characters from `lo` to `hi`.
fn runs(lo: u32, hi: u32) -> impl Iterator<Item = &'static (u32, u32, i32, bool)> {
    RUNS[RUNS.partition_point(|r| r.1 < lo)..]
        .iter()
        .take_while(move |r| r.0 <= hi)
}

fn next(c: u32) -> Option<u32> {
    let &(first, _, delta, pairs) = runs(c, c).next()?;
    Some(if pairs {
        first + ((c - first) ^ 1)
    } else {
        c.wrapping_add_signed(delta)
    })
}

/// The cases of `c`, itself first.
fn cases(c: u32) -> impl Iterator<Item = u32> {
    std::iter::successors(Some(c), move |&x| next(x).filter(|&n| n != c))
}

fn has_cases(c: char) -> bool {
    !c.is_ascii() && next(u32::from(c)).is_some()
}

/// Whether a literal holds a letter past ASCII that has other cases.
pub(crate) fn has_cased(bytes: &[u8]) -> bool {
    bytes
        .utf8_chunks()
        .any(|chunk| chunk.valid().chars().any(has_cases))
}

/// Spells out each letter past ASCII that has other cases: in a literal it
/// becomes a class of its cases, and a class takes the cases of its
/// members. Whether it changed the node.
pub(crate) fn expand(node: &mut Node) -> bool {
    match node {
        Node::Literal(bytes) if has_cased(bytes) => {
            *node = Node::of_seq(spell(bytes));
            true
        }
        Node::Class(cls) => close(cls),
        Node::Concat(nodes) => {
            let changed = nodes
                .iter_mut()
                .fold(false, |changed, n| expand(n) | changed);
            if changed {
                // A literal spelled out is a sequence: put its pieces in line.
                let mut flat = Vec::with_capacity(nodes.len());
                for n in std::mem::take(nodes) {
                    match n {
                        Node::Concat(pieces) => flat.extend(pieces),
                        n => flat.push(n),
                    }
                }
                *nodes = flat;
            }
            changed
        }
        Node::Brace(nodes) => nodes
            .iter_mut()
            .fold(false, |changed, n| expand(n) | changed),
        _ => false,
    }
}

/// The runs of a literal's characters, with a class in place of each
/// letter that has other cases.
fn spell(bytes: &[u8]) -> Vec<Node> {
    let (mut out, mut run) = (Vec::new(), Vec::new());
    for chunk in bytes.utf8_chunks() {
        for c in chunk.valid().chars() {
            if !has_cases(c) {
                run.extend_from_slice(c.encode_utf8(&mut [0; 4]).as_bytes());
                continue;
            }
            if !run.is_empty() {
                out.push(Node::Literal(std::mem::take(&mut run)));
            }
            let ranges = cases(u32::from(c))
                .filter_map(char::from_u32)
                .map(|c| (c, c));
            out.push(Node::Class(CharClass {
                negated: false,
                ranges: ranges.collect(),
            }));
        }
        run.extend_from_slice(chunk.invalid());
    }
    if !run.is_empty() {
        out.push(Node::Literal(run));
    }
    out
}

/// Adds the cases of the members, a whole range of a run at a time: a run
/// moves a range by its `delta`, and a run of pairs widens it to whole
/// pairs. Whether it added any.
fn close(cls: &mut CharClass) -> bool {
    let mut set: Vec<(u32, u32)> = cls
        .ranges
        .iter()
        .map(|&(lo, hi)| (u32::from(lo), u32::from(hi)))
        .collect();
    merge(&mut set);
    let mut changed = false;
    loop {
        let held = |(lo, hi): (u32, u32)| {
            let i = set.partition_point(|r| r.1 < lo);
            set.get(i).is_some_and(|r| r.0 <= lo && hi <= r.1)
        };
        let mut found = Vec::new();
        for &(lo, hi) in &set {
            for &(first, last, delta, pairs) in runs(lo, hi) {
                let (lo, hi) = (lo.max(first), hi.min(last));
                let image = if pairs {
                    (lo - (lo - first) % 2, hi + 1 - (hi - first) % 2)
                } else {
                    (lo.wrapping_add_signed(delta), hi.wrapping_add_signed(delta))
                };
                if !held(image) {
                    found.push(image);
                }
            }
        }
        if found.is_empty() {
            break;
        }
        set.append(&mut found);
        merge(&mut set);
        changed = true;
    }
    if changed {
        cls.ranges = set
            .into_iter()
            .filter_map(|(lo, hi)| Some((char::from_u32(lo)?, char::from_u32(hi)?)))
            .collect();
    }
    changed
}
