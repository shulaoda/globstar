pub(crate) mod bits;
mod chain;
mod graph;
mod graph_nfa;
mod wild;

use crate::CompileOptions;
use crate::dir_match::DirMatch;
use crate::engine::bytes::{self, has_escaped_sep};
use crate::parse::ast::{Node, ends_in_globstar};

use bits::ByteSketch;
use chain::{ChainIndex, Gate, Line, Literals, MAX_CHAINS, Paths, Shape};
use graph::{Elem, Graph, node_weight, room};
use graph_nfa::{AnyNfa, any_nfa};

type Bytes = Box<[u8]>;

#[derive(Debug, Clone)]
pub(crate) struct SegmentMatcher {
    kind: Kind,
    elems: Box<[Elem]>,
    suffixes: Box<[Bytes]>,
    suffix_last: ByteSketch,
    prefixes: Box<[Bytes]>,
    case_insensitive: bool,
    dot: bool,
    /// On a lone line, where the elements that can take the empty last
    /// name of `d/` begin (GLOB_SPEC §15.2): the last element when it
    /// names the directory, or a `G0` just before it, which takes no
    /// segment. The length when the last element does not.
    names_from: u32,
}

#[derive(Debug, Clone)]
enum Kind {
    Line(Line),
    Union(Box<Union>),
}

#[derive(Debug, Clone)]
enum Union {
    Set(Box<Literals>),
    Graph {
        nfa: AnyNfa,
        paths: Paths,
        route: Route,
    },
}

#[derive(Debug, Clone)]
enum Route {
    Nfa,
    Gates(Box<[Gate]>),
    Index(Box<ChainIndex>),
}

impl SegmentMatcher {
    pub(crate) fn build(mut body: Node, opts: CompileOptions, fold: bool) -> Box<Self> {
        let (dot, ci) = (opts.dot, opts.case_insensitive);
        let mut survey = graph::survey(body.seq());
        // The prefixes keep the pattern's spelling, and the suffixes take the
        // cases that `fold` spells out.
        let prefixes = static_prefixes(&body, survey.weight);
        if fold && crate::fold::expand(&mut body) {
            survey = graph::survey(body.seq());
        }
        let suffixes = suffixes(&body);
        let mut graph = Graph::build(&mut body, survey, dot, ci);
        let paths = graph.paths(ci);
        #[cfg(feature = "internals")]
        let paths = if opts.force_nfa { None } else { paths };
        let Paths {
            mut literals,
            mut chains,
        } = paths.unwrap_or_default();
        let index = ChainIndex::new(literals.as_deref(), &chains, &graph, ci);
        if index.is_none() && chains.len() > MAX_CHAINS {
            literals = None;
            chains = Box::default();
        }
        let kind = match (literals, &chains[..]) {
            (None, [c]) if let Shape::Line(line) = c.shape => {
                if !c.nodes.is_empty() {
                    graph.elems = c
                        .nodes
                        .iter()
                        .map(|&n| std::mem::replace(&mut graph.elems[n as usize], Elem::Join))
                        .collect();
                }
                Kind::Line(line)
            }
            (Some(set), []) => {
                graph.elems.clear();
                Kind::Union(Box::new(Union::Set(set)))
            }
            (literals, _) => {
                let route = match index {
                    Some(index) => Route::Index(index),
                    None if chains.is_empty() => Route::Nfa,
                    None => Route::Gates(chains.iter().map(|c| c.gate(&graph.elems, ci)).collect()),
                };
                Kind::Union(Box::new(Union::Graph {
                    paths: Paths { literals, chains },
                    nfa: any_nfa(&graph.elems, ci, graph.edges.as_ref(), graph.glue.take()),
                    route,
                }))
            }
        };
        let n = graph.elems.len();
        let names_from = match &graph.elems[..] {
            [.., Elem::G0, e] if e.names_dir() => n - 2,
            [.., e] if e.names_dir() => n - 1,
            _ => n,
        } as u32;
        Box::new(SegmentMatcher {
            suffix_last: ByteSketch::of_last_bytes(suffixes.iter().map(|s| &s[..]), ci),
            suffixes,
            kind,
            elems: graph.elems.into_boxed_slice(),
            prefixes,
            case_insensitive: ci,
            dot,
            names_from,
        })
    }

    pub(crate) fn static_prefixes(&self) -> Vec<Vec<u8>> {
        self.prefixes.iter().map(|p| p.to_vec()).collect()
    }

    #[inline]
    pub(crate) fn is_match(&self, path: &[u8]) -> bool {
        if !self.prefilter(path) {
            return false;
        }
        match &self.kind {
            Kind::Line(line) => self.line_matches(line, path),
            Kind::Union(union) => match union.as_ref() {
                Union::Set(set) => set.contains(path, self.case_insensitive),
                Union::Graph { paths, nfa, route } => match route {
                    Route::Nfa => nfa.is_match(self, path),
                    Route::Index(index) => self.indexed_chain_matches(index, paths, nfa, path),
                    Route::Gates(gates) => self.any_chain_matches(gates, paths, path),
                },
            },
        }
    }

    pub(crate) fn match_dir(&self, dir_path: &[u8]) -> DirMatch {
        match &self.kind {
            Kind::Line(line) => self.chain_dir(line, dir_path),
            Kind::Union(union) => match union.as_ref() {
                Union::Set(set) => set.match_dir(dir_path, self.case_insensitive),
                Union::Graph { nfa, .. } => nfa.match_dir(self, dir_path),
            },
        }
    }

    #[inline]
    fn prefilter(&self, path: &[u8]) -> bool {
        match &self.suffixes[..] {
            [] => true,
            [one] => bytes::ends_with_pattern(path, one, self.case_insensitive),
            set => {
                self.suffix_last.may_end(path)
                    && set
                        .iter()
                        .any(|s| bytes::ends_with_pattern(path, s, self.case_insensitive))
            }
        }
    }

    #[inline]
    fn lit_eq(&self, lit: &[u8], seg: &[u8]) -> bool {
        lit.len() == seg.len() && self.affix_eq(lit, seg)
    }

    #[inline(always)]
    fn affix_eq(&self, part: &[u8], seg_part: &[u8]) -> bool {
        bytes::affix_eq(part, seg_part, self.case_insensitive)
    }
}

const MAX_SUFFIX_SET: usize = 16;
const MAX_HEAD_DEPTH: usize = 64;

fn suffixes(body: &Node) -> Box<[Bytes]> {
    let nodes = body.seq();
    let run = trailing(nodes, false);
    if run.is_empty() {
        return suffix_set(nodes);
    }
    let mut acc = Vec::with_capacity(run.iter().map(node_weight).sum());
    push_run(run, &mut acc);
    Box::new([acc.into_boxed_slice()])
}

fn trailing(nodes: &[Node], after_globstar: bool) -> &[Node] {
    let mut from = nodes.len();
    while from > 0 {
        match &nodes[from - 1] {
            Node::Literal(_) => {}
            Node::Separator if !ends_in_globstar(&nodes[..from - 1], after_globstar) => {}
            _ => break,
        }
        from -= 1;
    }
    &nodes[from..]
}

fn push_run(run: &[Node], acc: &mut Vec<u8>) {
    for node in run {
        match node {
            Node::Literal(bytes) => acc.extend_from_slice(bytes),
            _ => acc.push(b'/'),
        }
    }
}

fn suffix_set(nodes: &[Node]) -> Box<[Bytes]> {
    let Some(Node::Brace(branches)) = nodes.last() else {
        return Box::default();
    };
    let before = &nodes[..nodes.len() - 1];
    let mut common = Vec::new();
    push_run(trailing(before, false), &mut common);
    let after_globstar = ends_in_globstar(before, false);
    let many = branches.len() > MAX_SUFFIX_SET;
    let mut set = Vec::new();
    let mut shared: Option<Vec<u8>> = None;
    let mut acc = Vec::new();
    for branch in branches {
        acc.clear();
        if !many
            && branch
                .seq()
                .iter()
                .all(|n| matches!(n, Node::Literal(_) | Node::Separator))
        {
            acc.extend_from_slice(&common);
        }
        push_run(trailing(branch.seq(), after_globstar), &mut acc);
        if acc.is_empty() {
            return Box::default();
        }
        if !many {
            set.push(Bytes::from(&acc[..]));
            continue;
        }
        shared = Some(match shared {
            None => acc.clone(),
            Some(s) => {
                let n = s
                    .iter()
                    .rev()
                    .zip(acc.iter().rev())
                    .take_while(|(a, b)| a == b)
                    .count();
                s[s.len() - n..].to_vec()
            }
        });
    }
    match shared {
        None => set.into_boxed_slice(),
        Some(s) if s.is_empty() => Box::default(),
        Some(s) => Box::new([s.into_boxed_slice()]),
    }
}

fn static_prefixes(body: &Node, weight: usize) -> Box<[Bytes]> {
    let mut out = heads(body, weight, false);
    if out.len() > 1 {
        out = dedupe(out);
    }
    out.into_boxed_slice()
}

pub(crate) fn named_paths(body: &Node) -> Vec<Bytes> {
    heads(body, graph::survey(body.seq()).weight, true)
}

/// The literal head of each expansion. With `named` it is the folder the
/// expansion goes on below, and a head that another covers is kept.
fn heads(body: &Node, weight: usize, named: bool) -> Vec<Bytes> {
    let read_at = |depth| {
        let mut heads = Heads {
            named,
            spent: 0,
            budget: room(weight),
            copied: 0,
            out: Vec::with_capacity(1),
        };
        heads.read(body.seq(), None, &mut Vec::new(), 0, depth);
        heads
    };
    let mut heads = read_at(0);
    if heads.copied > heads.budget {
        heads = read_at(MAX_HEAD_DEPTH);
    }
    heads.out
}

struct Then<'a> {
    nodes: &'a [Node],
    next: Option<&'a Then<'a>>,
}

struct Heads {
    named: bool,
    spent: usize,
    budget: usize,
    copied: usize,
    out: Vec<Bytes>,
}

impl Heads {
    fn afford(&mut self, n: usize) -> bool {
        if self.spent + n > self.budget {
            return false;
        }
        self.spent += n;
        true
    }

    fn covered(&self) -> bool {
        !self.named && self.out.last().is_some_and(|h| h.is_empty())
    }

    fn read<'a>(
        &mut self,
        mut nodes: &'a [Node],
        mut then: Option<&'a Then<'a>>,
        acc: &mut Vec<u8>,
        mut boundary: usize,
        depth: usize,
    ) {
        let mark = acc.len();
        let end = loop {
            let Some((node, rest)) = nodes.split_first() else {
                match then {
                    Some(t) => {
                        nodes = t.nodes;
                        then = t.next;
                        continue;
                    }
                    None if self.named => break boundary,
                    None => break acc.len(),
                }
            };
            match node {
                Node::Literal(bytes) if has_escaped_sep(bytes) => {
                    acc.truncate(mark);
                    return;
                }
                Node::Literal(bytes) if self.afford(bytes.len()) => acc.extend_from_slice(bytes),
                Node::Separator if self.afford(1) => {
                    acc.push(b'/');
                    boundary = acc.len();
                }
                Node::Brace(bs) if depth < MAX_HEAD_DEPTH && self.afford(bs.len()) => {
                    let after = Then {
                        nodes: rest,
                        next: then,
                    };
                    for branch in bs {
                        if self.covered() {
                            break;
                        }
                        self.read(branch.seq(), Some(&after), acc, boundary, depth + 1);
                    }
                    acc.truncate(mark);
                    return;
                }
                Node::Brace(bs)
                    if self.afford(bs.len())
                        && bs
                            .iter()
                            .all(|b| matches!(b.seq().first(), Some(Node::Separator))) =>
                {
                    break acc.len();
                }
                _ => break boundary,
            }
            nodes = rest;
        };
        let mut head = &acc[..end];
        while let [rest @ .., b'/'] = head {
            head = rest;
        }
        self.copied += acc.len();
        if self.copied > self.budget {
            self.out = vec![Bytes::default()];
        } else {
            self.out.push(Bytes::from(head));
        }
        acc.truncate(mark);
    }
}

fn dedupe(mut prefixes: Vec<Bytes>) -> Vec<Bytes> {
    prefixes.sort_unstable();
    if prefixes[0].is_empty() {
        return vec![Bytes::default()];
    }
    let mut kept: Vec<Bytes> = Vec::new();
    let mut up: Vec<usize> = Vec::new();
    let mut top = usize::MAX;
    for p in prefixes {
        while top != usize::MAX && !p.starts_with(&kept[top]) {
            top = up[top];
        }
        if top != usize::MAX && (p.len() == kept[top].len() || p[kept[top].len()] == b'/') {
            continue;
        }
        up.push(top);
        top = kept.len();
        kept.push(p);
    }
    kept
}

#[cfg(feature = "internals")]
impl SegmentMatcher {
    pub(crate) fn shape(&self) -> String {
        use wild::WildKind;

        let elems: Vec<&str> = self
            .elems
            .iter()
            .map(|e| match e {
                Elem::Lit(_) => "L",
                Elem::Wild(w) => match w.kind {
                    WildKind::Affix(_) => "W:affix",
                    WildKind::Suffixes(_) => "W:set",
                    WildKind::Pieces(_) => "W:pieces",
                    WildKind::Generic(_) => "W:nfa",
                },
                Elem::G0 => "G0",
                Elem::G1 => "G1",
                Elem::Join => "J",
                Elem::Piece(_) => "P",
            })
            .collect();
        let mut runs: Vec<String> = Vec::new();
        let mut i = 0;
        while i < elems.len() {
            let n = elems[i..].iter().take_while(|&&e| e == elems[i]).count();
            runs.push(if n > 1 {
                format!("{}({n})", elems[i])
            } else {
                elems[i].into()
            });
            i += n;
        }
        let (chains, literals, nfa) = match &self.kind {
            Kind::Line(_) => (1, None, "none"),
            Kind::Union(union) => match union.as_ref() {
                Union::Set(set) => (0, Some(set.len()), "none"),
                Union::Graph { paths, nfa, .. } => (
                    paths.chains.len(),
                    paths.literals.as_ref().map(|set| set.len()),
                    match nfa {
                        AnyNfa::Small(_) => "small",
                        AnyNfa::Wide(_) => "wide",
                        AnyNfa::Sparse(_) => "sparse",
                    },
                ),
            },
        };
        let mut parts = Vec::new();
        if !runs.is_empty() {
            parts.push(runs.join(" "));
        }
        parts.push(format!("chains {chains}"));
        if let Some(n) = literals {
            parts.push(format!("literals {n}"));
        }
        parts.push(format!("nfa {nfa}"));
        parts.join(" | ")
    }
}
