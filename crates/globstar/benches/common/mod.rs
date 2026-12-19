//! The bench corpus, read from `fixtures/`, and globset's setup. The JS
//! benches read the same files, so the rows of the two runtimes line up.
//! `tools/memory-check` includes this module by path, so that it measures
//! the matchers the benches time.
#![allow(dead_code)]

use std::sync::LazyLock;

/// A path no row matches: a first call on it runs every part a matcher
/// left for its first use.
pub const MISS: &str = "crates/core/src/foo";

/// The 11 paths the match benches answer.
pub static PATHS: LazyLock<Vec<&str>> =
    LazyLock::new(|| lines(include_str!("../../../../fixtures/bench/paths.txt")));

/// The directories above [`PATHS`], each once, in the order a walk meets
/// them: what `match_dir` is asked on the way to those files.
pub static DIRS: LazyLock<Vec<&str>> = LazyLock::new(|| {
    let mut dirs: Vec<&str> = Vec::new();
    for path in PATHS.iter() {
        for (at, _) in path.match_indices('/') {
            if !dirs.contains(&&path[..at]) {
                dirs.push(&path[..at]);
            }
        }
    }
    dirs
});

/// `(label, pattern)`.
pub static SINGLE: LazyLock<Vec<(&str, &str)>> = LazyLock::new(|| {
    lines(include_str!("../../../../fixtures/bench/single.tsv"))
        .into_iter()
        .map(|l| l.split_once('\t').expect("label<TAB>pattern"))
        .collect()
});

/// `(label, patterns)`: the sets file, the three list files,
/// `infix-dirs-100`, the three real `.gitignore` sets, and `all-cases`,
/// every pattern of the bench but the last four in one union.
pub static SETS: LazyLock<Vec<(&str, Vec<&str>)>> = LazyLock::new(|| {
    let mut sets: Vec<(&str, Vec<&str>)> =
        lines(include_str!("../../../../fixtures/bench/sets.tsv"))
            .into_iter()
            .map(|l| {
                let mut cols = l.split('\t');
                (cols.next().unwrap(), cols.collect())
            })
            .collect();
    sets.extend([
        (
            "ignore-list-40",
            lines(include_str!("../../../../fixtures/bench/ignore-list.txt")),
        ),
        (
            "file-list-100",
            lines(include_str!("../../../../fixtures/bench/file-list.txt")),
        ),
        (
            "gitignore-89",
            lines(include_str!(
                "../../../../fixtures/bench/gitignore-list.txt"
            )),
        ),
    ]);
    let mut all: Vec<&str> = Vec::new();
    for p in SINGLE
        .iter()
        .map(|&(_, p)| p)
        .chain(sets.iter().flat_map(|(_, ps)| ps.iter().copied()))
    {
        if !all.contains(&p) {
            all.push(p);
        }
    }
    sets.extend([
        (
            "infix-dirs-100",
            lines(include_str!("../../../../fixtures/bench/infix-list.txt")),
        ),
        (
            "global-586",
            lines(include_str!(
                "../../../../fixtures/bench/gitignore-global.txt"
            )),
        ),
        (
            "openssl-500",
            lines(include_str!(
                "../../../../fixtures/bench/gitignore-openssl.txt"
            )),
        ),
        (
            "joomla-705",
            lines(include_str!(
                "../../../../fixtures/bench/gitignore-joomla.txt"
            )),
        ),
        ("all-cases", all),
    ]);
    sets
});

/// globset's matcher for one pattern. `literal_separator` keeps `*` and
/// `?` inside one segment, as in every other library of the bench.
pub fn globset_matcher(pattern: &str) -> globset::GlobMatcher {
    globset_glob(pattern).compile_matcher()
}

/// globset's matcher for a set: one `GlobSet`.
pub fn globset_set(patterns: &[&str]) -> globset::GlobSet {
    let mut set = globset::GlobSetBuilder::new();
    for p in patterns {
        set.add(globset_glob(p));
    }
    set.build().expect("globset build")
}

fn globset_glob(pattern: &str) -> globset::Glob {
    globset::GlobBuilder::new(pattern)
        .literal_separator(true)
        .build()
        .expect("globset parse")
}

fn lines(text: &'static str) -> Vec<&'static str> {
    text.lines()
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .collect()
}
