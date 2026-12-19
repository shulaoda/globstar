//! Multi-pattern walks against globwalk and `ignore::WalkBuilder` on
//! two tree scales (123 and 24,403 files) with a 4- and a
//! 10-pattern set, which leave no folder to skip, a rooted set and an
//! ignore list. `wax::walk` takes one pattern, so it is left out.

use criterion::{Criterion, criterion_group, criterion_main};
use globstar::Glob;
use globstar_walk::{Walk, WalkOptions};
use ignore::{WalkBuilder, overrides::OverrideBuilder};
use std::fs;
use std::hint::black_box;
use std::path::{Path, PathBuf};

const TREE_SCALES: &[&TreeShape] = &[&TREE_SMALL, &TREE_LARGE];

struct TreeShape {
    name: &'static str,
    /// `src/<area>/module_<n>.<ext>` for every area × module × one of
    /// four extensions, and the same files again under `subs` sub-folders
    /// of each area.
    areas: usize,
    modules: usize,
    subs: usize,
    /// `tests/{unit,integration}/test_<n>.ts`.
    tests: usize,
    /// `node_modules/pkg<n>/{src,dist}/…`.
    pkgs: usize,
    files_per_pkg: usize,
    /// `dist/chunk_<n>.{js,js.map}`.
    dist_chunks: usize,
}

const TREE_SMALL: TreeShape = TreeShape {
    name: "small",
    areas: 1,
    modules: 5,
    subs: 1,
    tests: 5,
    pkgs: 5,
    files_per_pkg: 5,
    dist_chunks: 10,
};

const TREE_LARGE: TreeShape = TreeShape {
    name: "large",
    areas: 5,
    modules: 50,
    subs: 10,
    tests: 200,
    pkgs: 200,
    files_per_pkg: 30,
    dist_chunks: 500,
};

const PATTERNS_SMALL: &[&str] = &["**/*.ts", "**/*.tsx", "**/*.js", "**/*.jsx"];

const PATTERNS_HUGE: &[&str] = &[
    "src/**/*.ts",
    "src/**/*.tsx",
    "tests/**/*.test.ts",
    "**/*.json",
    "**/package.json",
    "components/**/*.vue",
    "scripts/**/*.sh",
    "docs/**/*.md",
    "src/**/*.spec.ts",
    "**/*.md",
];

/// `(label, patterns, ignore)`.
const SETS: &[(&str, &[&str], &[&str])] = &[
    ("multi-small", PATTERNS_SMALL, &[]),
    ("multi-huge", PATTERNS_HUGE, &[]),
    ("rooted", &["src/**/*.ts", "tests/**/*.ts"], &[]),
    (
        "ignore",
        &["**/*.ts", "**/*.js"],
        &["**/node_modules/**", "dist/**"],
    ),
];

/// The tree's files, made again unless `.built` lists them and they are all
/// there (the OS may clean a temp folder), three of them under dot folders
/// so that a walker's `dot` shows.
fn build_tree(shape: &TreeShape) -> (PathBuf, Vec<String>) {
    let mut paths: Vec<String> = Vec::new();
    let area_names: &[&str] = &["cli", "server", "client", "core", "shared"];
    for area_idx in 0..shape.areas {
        let area = area_names[area_idx % area_names.len()];
        for module in 0..shape.modules {
            for ext in &["ts", "rs", "js", "md"] {
                paths.push(format!("src/{area}/module_{module}.{ext}"));
                for sub in 0..shape.subs {
                    paths.push(format!("src/{area}/sub{sub}/file_{module}.{ext}"));
                }
            }
        }
    }
    for i in 0..shape.tests {
        paths.push(format!("tests/unit/test_{i}.ts"));
        paths.push(format!("tests/integration/test_{i}.ts"));
    }
    for pkg in 0..shape.pkgs {
        for file in 0..shape.files_per_pkg {
            paths.push(format!("node_modules/pkg{pkg}/src/file{file}.ts"));
            paths.push(format!("node_modules/pkg{pkg}/dist/bundle{file}.js"));
        }
    }
    for i in 0..shape.dist_chunks {
        paths.push(format!("dist/chunk_{i}.js"));
        paths.push(format!("dist/chunk_{i}.js.map"));
    }
    paths.extend([".cache/build.js", ".cache/notes.md", "src/.local/state.ts"].map(String::from));

    let root = std::env::temp_dir().join(format!("glob-bench-tree-multi-{}", shape.name));
    let sentinel = root.join(".built");
    let listed = paths.join("\n");
    let whole = fs::read_to_string(&sentinel).ok().as_deref() == Some(listed.as_str())
        && paths.iter().all(|p| root.join(p).exists());
    if !whole {
        let _ = fs::remove_dir_all(&root);
        for rel in &paths {
            let p = root.join(rel);
            fs::create_dir_all(p.parent().unwrap()).expect("create parent dir");
            fs::File::create(&p).expect("create file");
        }
        fs::write(&sentinel, &listed).expect("create sentinel");
    }
    (root, paths)
}

/// Each walker must find the files globstar's matcher picks from the
/// tree's own list before it is timed, or the bench stops. A walk returns
/// the paths it found, as a caller would keep them.
fn bench_combo(
    c: &mut Criterion,
    scale: &str,
    root: &Path,
    paths: &[String],
    label: &str,
    patterns: &[&str],
    ignore: &[&str],
) {
    let glob = Glob::union(patterns).unwrap();
    let skip: Vec<Glob> = ignore.iter().map(|p| Glob::new(p).unwrap()).collect();
    let mut want: Vec<PathBuf> = paths
        .iter()
        .filter(|p| glob.is_match(p.as_bytes()) && !skip.iter().any(|g| g.is_match(p.as_bytes())))
        .map(|p| root.join(p))
        .collect();
    want.sort();
    // globwalk and the ignore crate take an ignore entry as a `!` pattern.
    let all: Vec<String> = patterns
        .iter()
        .map(|p| p.to_string())
        .chain(ignore.iter().map(|p| format!("!{p}")))
        .collect();
    let globstar_walk = || {
        let opts = WalkOptions {
            dot: true,
            ignore: black_box(ignore).iter().map(|p| p.to_string()).collect(),
            ..WalkOptions::new(root)
        };
        let w = Walk::from_patterns(black_box(patterns), opts).unwrap();
        w.filter_map(|e| e.ok()).map(|e| e.into_path()).collect()
    };
    let globwalk = || {
        globwalk::GlobWalkerBuilder::from_patterns(root, black_box(&all))
            .build()
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.into_path())
            .collect()
    };
    let ignore = || {
        let mut ob = OverrideBuilder::new(root);
        for p in &all {
            ob.add(black_box(p)).unwrap();
        }
        let ov = ob.build().unwrap();
        let mut wb = WalkBuilder::new(root);
        wb.standard_filters(false);
        wb.hidden(false);
        wb.overrides(ov);
        wb.build()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_type().is_some_and(|t| t.is_file()))
            .map(|e| e.into_path())
            .collect()
    };
    let walkers: [(&str, &dyn Fn() -> Vec<PathBuf>); 3] = [
        ("globstar_walk", &globstar_walk),
        ("globwalk", &globwalk),
        ("ignore", &ignore),
    ];
    let mut g = c.benchmark_group(format!("walk_{scale}_{label}"));
    for (name, walk) in walkers {
        let mut found = walk();
        found.sort();
        assert!(
            found == want,
            "{name} finds other files on the {scale} tree, {label}"
        );
        g.bench_function(name, |b| b.iter(|| black_box(walk())));
    }
    g.finish();
}

fn run(c: &mut Criterion) {
    for shape in TREE_SCALES {
        let (root, paths) = build_tree(shape);
        for &(label, patterns, ignore) in SETS {
            bench_combo(c, shape.name, &root, &paths, label, patterns, ignore);
        }
    }
}

criterion_group!(benches, run);
criterion_main!(benches);
