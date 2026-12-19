//! `Glob::union` against the others' set APIs: globset through one
//! `GlobSet`, wax through `wax::any`. The fast-glob crate has no set, so
//! its column loops its single-pattern function over the set, stopping at
//! the first hit, as a caller would.

use criterion::{Criterion, criterion_group, criterion_main};
use globstar::Glob;
use std::hint::black_box;
use std::path::Path;
use wax::Program as _;

mod common;
use common::{MISS, PATHS, SETS, globset_set};

fn build_globstar(patterns: &[&str]) -> Glob {
    Glob::union(patterns.iter().copied()).expect("globstar parse")
}

fn build_wax<'a>(patterns: &[&'a str]) -> wax::Any<'a> {
    wax::any(patterns.iter().copied()).expect("wax parse")
}

/// Every library gives globstar's answer on every pair, the miss path
/// included, so the rows time the same answers.
fn assert_all_agree() {
    for (label, patterns) in SETS.iter() {
        let globstar = build_globstar(patterns);
        let globset = globset_set(patterns);
        let wax = build_wax(patterns);
        assert!(
            !globstar.is_match(MISS.as_bytes()),
            "`{label}` matches {MISS}"
        );
        for &path in PATHS.iter().chain([&MISS]) {
            let want = globstar.is_match(path.as_bytes());
            for (name, got) in [
                ("globset", globset.is_match(Path::new(path))),
                ("wax", wax.is_match(path)),
                (
                    "fast_glob",
                    patterns.iter().any(|p| fast_glob::glob_match(p, path)),
                ),
            ] {
                assert_eq!(
                    want, got,
                    "globstar and {name} disagree on `{label}` / `{path}`"
                );
            }
        }
    }
}

fn bench_build(c: &mut Criterion, label: &str, patterns: &[&str]) {
    let mut group = c.benchmark_group(format!("build_{label}"));
    group.bench_function("globstar", |b| {
        b.iter(|| black_box(build_globstar(black_box(patterns))));
    });
    group.bench_function("globset", |b| {
        b.iter(|| black_box(globset_set(black_box(patterns))));
    });
    group.bench_function("wax", |b| {
        b.iter(|| black_box(build_wax(black_box(patterns))));
    });
    group.finish();
}

/// Regex-backed matchers build their search cache on first use, and a
/// miss makes separate matchers all run.
fn bench_compile(c: &mut Criterion, label: &str, patterns: &[&str]) {
    let mut group = c.benchmark_group(format!("compile_{label}"));
    group.bench_function("globstar", |b| {
        b.iter(|| black_box(build_globstar(black_box(patterns)).is_match(MISS.as_bytes())));
    });
    group.bench_function("globset", |b| {
        b.iter(|| black_box(globset_set(black_box(patterns)).is_match(Path::new(MISS))));
    });
    group.bench_function("wax", |b| {
        b.iter(|| black_box(build_wax(black_box(patterns)).is_match(MISS)));
    });
    group.finish();
}

fn bench_match(c: &mut Criterion, label: &str, patterns: &[&str]) {
    let globstar = build_globstar(patterns);
    let globset = globset_set(patterns);
    let wax = build_wax(patterns);

    let mut group = c.benchmark_group(format!("match_{label}"));
    group.bench_function("globstar", |b| {
        b.iter(|| {
            for p in PATHS.iter() {
                black_box(globstar.is_match(black_box(p.as_bytes())));
            }
        });
    });
    group.bench_function("globset", |b| {
        b.iter(|| {
            for p in PATHS.iter() {
                black_box(globset.is_match(black_box(Path::new(p))));
            }
        });
    });
    group.bench_function("wax", |b| {
        b.iter(|| {
            for p in PATHS.iter() {
                black_box(wax.is_match(black_box(*p)));
            }
        });
    });
    group.bench_function("fast_glob", |b| {
        b.iter(|| {
            for p in PATHS.iter() {
                let any = patterns
                    .iter()
                    .any(|pat| fast_glob::glob_match(black_box(pat), black_box(*p)));
                black_box(any);
            }
        });
    });
    group.finish();
}

fn bench_all(c: &mut Criterion) {
    assert_all_agree();
    for (label, patterns) in SETS.iter() {
        bench_build(c, label, patterns);
        bench_compile(c, label, patterns);
        bench_match(c, label, patterns);
    }
}

criterion_group!(benches, bench_all);
criterion_main!(benches);
