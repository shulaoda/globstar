//! Single patterns against globset, wax and fast_glob, on the corpus the
//! JS benches read. Three rows per pattern: `build` (a fresh matcher),
//! `compile` (the build and its first call, a non-match) and `match` (a
//! compiled matcher over every path of [`PATHS`]). `fast_glob` is
//! stateless, so it has a `match` row only.

use criterion::{Criterion, criterion_group, criterion_main};
use globstar::Glob;
use std::hint::black_box;
use std::path::Path;
use wax::Program as _;

mod common;
use common::{MISS, PATHS, SINGLE, globset_matcher};

fn build_globstar(pattern: &str) -> Glob {
    Glob::new(pattern).expect("globstar parse")
}

fn build_wax(pattern: &str) -> wax::Glob<'_> {
    wax::Glob::new(pattern).expect("wax parse")
}

/// Every library gives globstar's answer on every pair, the miss path
/// included, so the rows time the same answers.
fn assert_all_agree() {
    for &(label, pattern) in SINGLE.iter() {
        let globstar = build_globstar(pattern);
        let globset = globset_matcher(pattern);
        let wax = build_wax(pattern);
        assert!(
            !globstar.is_match(MISS.as_bytes()),
            "`{label}` matches {MISS}"
        );
        for &path in PATHS.iter().chain([&MISS]) {
            let want = globstar.is_match(path.as_bytes());
            for (name, got) in [
                ("globset", globset.is_match(Path::new(path))),
                ("wax", wax.is_match(path)),
                ("fast_glob", fast_glob::glob_match(pattern, path)),
            ] {
                assert_eq!(
                    want, got,
                    "globstar and {name} disagree on `{label}` / `{path}`"
                );
            }
        }
    }
}

fn bench_build(c: &mut Criterion, label: &str, pattern: &str) {
    let mut group = c.benchmark_group(format!("build_{label}"));
    group.bench_function("globstar", |b| {
        b.iter(|| black_box(build_globstar(black_box(pattern))));
    });
    group.bench_function("globset", |b| {
        b.iter(|| black_box(globset_matcher(black_box(pattern))));
    });
    group.bench_function("wax", |b| {
        b.iter(|| black_box(build_wax(black_box(pattern))));
    });
    group.finish();
}

/// Regex-backed matchers build their search cache on first use, so the
/// build alone undercounts them.
fn bench_compile(c: &mut Criterion, label: &str, pattern: &str) {
    let mut group = c.benchmark_group(format!("compile_{label}"));
    group.bench_function("globstar", |b| {
        b.iter(|| black_box(build_globstar(black_box(pattern)).is_match(MISS.as_bytes())));
    });
    group.bench_function("globset", |b| {
        b.iter(|| black_box(globset_matcher(black_box(pattern)).is_match(Path::new(MISS))));
    });
    group.bench_function("wax", |b| {
        b.iter(|| black_box(build_wax(black_box(pattern)).is_match(MISS)));
    });
    group.finish();
}

fn bench_match(c: &mut Criterion, label: &str, pattern: &str) {
    let globstar = build_globstar(pattern);
    let globset = globset_matcher(pattern);
    let wax = build_wax(pattern);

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
    // Parses the pattern on every call.
    group.bench_function("fast_glob", |b| {
        b.iter(|| {
            for p in PATHS.iter() {
                black_box(fast_glob::glob_match(black_box(pattern), black_box(*p)));
            }
        });
    });
    group.finish();
}

fn bench_all(c: &mut Criterion) {
    assert_all_agree();
    for &(label, pattern) in SINGLE.iter() {
        bench_build(c, label, pattern);
        bench_compile(c, label, pattern);
        bench_match(c, label, pattern);
    }
}

criterion_group!(benches, bench_all);
criterion_main!(benches);
