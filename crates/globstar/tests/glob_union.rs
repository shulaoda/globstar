//! `Glob::union` against matching the members one by one, its error
//! contract, and its limits.

use globstar::{CompileOptions, DirMatch, Glob, GlobError};
use std::collections::BTreeSet;
use std::fs;

fn or_oracle(patterns: &[&str], path: &[u8]) -> bool {
    patterns
        .iter()
        .any(|p| Glob::new(p).unwrap().is_match(path))
}

#[test]
fn empty_throws() {
    let result = Glob::union(std::iter::empty::<&str>());
    assert!(matches!(result, Err(GlobError::EmptyPatternSet)));
}

// A union compiles whenever each member does, and answers as they do
// (GLOB_SPEC §16.1).
#[test]
fn members_that_compile_alone_compile_together() {
    let member = "{,/}".repeat(10) + "**/f";
    let members: Vec<String> = (0..10).map(|i| format!("{member}{i}")).collect();
    let refs: Vec<&str> = members.iter().map(String::as_str).collect();
    let union = Glob::union(&members).unwrap();
    for path in ["f0", "a/f3", "/f9", "a//b/f1", "///f2", "f", "a/f10"] {
        let want = or_oracle(&refs, path.as_bytes());
        assert_eq!(union.is_match(path.as_bytes()), want, "{path}");
    }
    assert!(union.is_match(b"a/f3") && !union.is_match(b"f"));
}

// One id more than a word has bits (64 chains and the literal set): the
// index picks by id, not by bit.
#[test]
fn a_union_past_a_words_chains_names_each_by_id() {
    let mut members: Vec<String> = (0..64).map(|i| format!("d{i}/**/*.x{i}")).collect();
    members.extend(["a/b.txt".into(), "c.txt".into()]);
    let union = Glob::union(&members).unwrap();
    assert!(union.shape().contains("| chains 64 | literals 2 |"));
    for i in 0..64 {
        let path = format!("d{i}/q/f.x{i}");
        assert!(union.is_match(path.as_bytes()), "{path}");
    }
    assert!(union.is_match(b"a/b.txt") && union.is_match(b"c.txt"));
    assert!(!union.is_match(b"d1/q/f.x2"));
}

// A key that 64 chains share picks all 64 in each inner segment it fits,
// so a path deep in such segments piles up repeats, which are dropped on
// the way.
#[test]
fn a_path_deep_in_shared_inner_keys_drops_repeated_picks() {
    let mut members: Vec<String> = (0..64).map(|i| format!("**/nnnn*/x{i}*/**")).collect();
    members.extend((0..6).map(|i| format!("**/mmmm*/y{i}*/**")));
    let union = Glob::union(&members).unwrap();
    assert!(union.shape().contains("| chains 70 |"), "{}", union.shape());
    for (tail, want) in [
        ("x63/f", true),
        ("x0/f", true),
        ("x0", false),
        ("mmmm/y5/f", true),
        ("z/f", false),
        ("y5/f", false),
    ] {
        let path = format!("nnnnA/nnnnB/nnnnC/nnnnD/nnnnE/{tail}");
        assert_eq!(union.is_match(path.as_bytes()), want, "{path}");
    }
}

// `k5/` names `k5` itself, not a path below it (GLOB_SPEC §15.2). In the
// sparse NFA a join stands between `k5` and that empty segment.
#[test]
fn a_sparse_union_matches_a_folder_whose_slash_alone_matches() {
    let members: Vec<String> = (0..60).map(|i| format!("k{i}{{/,*x/y}}")).collect();
    let union = Glob::union(&members).unwrap();
    assert!(union.shape().contains("nfa sparse"), "{}", union.shape());
    assert_eq!(union.match_dir(b"k5"), DirMatch::Match);
    assert_eq!(union.match_dir(b"k5ax"), DirMatch::Descend);
}

// Past 64 states the graph NFA keeps dense rows while they fit 4 KiB (170
// states).
#[test]
fn a_graph_past_64_states_keeps_dense_rows_within_bounds() {
    let wilds =
        |n: usize| -> Vec<String> { (0..n).map(|i| format!("src/*{i}/**/?*b{i}/*.ts")).collect() };
    let paths = [
        "",
        "x",
        "src",
        "src/a7",
        "src/a7/x",
        "src/a7/x/yb7/z.ts",
        "src/a7/yb7/z.ts",
        "src/a7/b7/z.ts",
        "src/a7/x/y/wb7/z.ts",
        "src/a54/q/wb54/k.ts",
        "src/a55/q/wb55/k.ts",
        "src/a7/x/yb7/z.js",
    ];
    for (members, nfa) in [(wilds(55), "wide"), (wilds(56), "sparse")] {
        let union = Glob::union(members.iter().map(String::as_str)).unwrap();
        let shape = union.shape();
        assert!(
            shape.ends_with(&format!("nfa {nfa}")),
            "{} x{}",
            members[0],
            members.len()
        );
        let each: Vec<Glob> = members.iter().map(|p| Glob::new(p).unwrap()).collect();
        for path in paths {
            let p = path.as_bytes();
            let any = |f: &dyn Fn(&Glob) -> bool| each.iter().any(f);
            assert_eq!(union.is_match(p), any(&|g| g.is_match(p)), "{path:?}");
            let dir = union.match_dir(p);
            assert_eq!(
                dir.matches(),
                any(&|g| g.match_dir(p).matches()),
                "{path:?}"
            );
            let below = any(&|g| g.match_dir(p).may_match_below());
            assert_eq!(dir.may_match_below(), below, "{path:?}");
        }
    }
}

// Past 64 chains the index alone picks them, by a key or by a literal
// anywhere in a segment, and a key of more than 64 picks the NFA. With
// more than 64 chains without either, more keys than the room, or nodes
// past four times the pattern's weight, the NFA serves alone.
#[test]
fn a_union_of_many_wildcard_members_keeps_its_chains_while_indexed() {
    let keyed: Vec<String> = (0..5000).map(|i| format!("d{i}/*/n{i}.js")).collect();
    let stems: Vec<String> = (0..100).map(|i| format!("**/abcd{i}*.js")).collect();
    let infixes: Vec<String> = (0..100).map(|i| format!("*{i}*/**")).collect();
    let keyless: Vec<String> = (1..=100).map(|i| "?".repeat(i) + "/**").collect();
    let crowded: Vec<String> = (0..100).map(|i| format!("d{i}/q{i}*/n.js")).collect();
    let product = vec!["{a/x,b/y}/".repeat(30) + "*.x"];
    let roomy: Vec<String> = (0..1100).map(|i| format!("d{i}/[a-h][a-h]x{i}")).collect();
    let (deep, shallow) = ("a/x/".repeat(30) + "f.x", "b/y/".repeat(29) + "f.x");
    for (members, chains) in [
        (&keyed, "| chains 5000 |"),
        (&stems, "| chains 100 |"),
        (&infixes, "| chains 100 |"),
        (&keyless, "| chains 0 |"),
        (&crowded, "| chains 100 |"),
        (&product, "| chains 0 |"),
        (&roomy, "| chains 0 |"),
    ] {
        let union = Glob::union(members).unwrap();
        assert!(union.shape().contains(chains), "{}", union.shape());
        let nfa = Glob::union_with(members, CompileOptions::default().force_nfa(true)).unwrap();
        for path in [
            "d7/x/n7.js",
            "d4999/q/n4999.js",
            "d7/x/n8.js",
            "d7/n7.js",
            "src/abcd17x.js",
            "src/abcdef.js",
            "a17b/c",
            "x17/",
            "d7/q7/n.js",
            "d7/q8/n.js",
            "d7/abx7",
            "d7/aix7",
            &deep,
            &shallow,
        ] {
            let want = nfa.is_match(path.as_bytes());
            assert_eq!(union.is_match(path.as_bytes()), want, "{path}");
        }
    }
    let union = Glob::union(&keyed).unwrap();
    assert!(union.is_match(b"d4999/q/n4999.js") && !union.is_match(b"d7/x/n8.js"));
}

// A literal inside a segment finds its member by search, in the first, an
// inner or the last segment, and gates try the members of a small union;
// members that share a key (`s*{i}x*` on `s`, `Q{i}*.ts` on `.ts`) are
// found by a literal the key does not read, in the segment the key hits,
// in either case under `ci`.
#[test]
fn a_union_finds_a_member_by_a_literal_inside_a_segment() {
    let small = ["**/*foo*/**", "*bar*/**", "**/*baz*", "**/*Q?x*"].map(String::from);
    let shared: Vec<String> = (0..100).map(|i| format!("**/s*{i}x*")).collect();
    let mixed: Vec<String> = (0..12).map(|i| format!("**/*w{i}q*")).collect();
    let deep: Vec<String> = (0..12)
        .flat_map(|i| [format!("**/s*{i}y*/**"), format!("t*{i}y*/**")])
        .collect();
    let ends: Vec<String> = (0..12)
        .flat_map(|i| {
            [
                format!("**/src*{i}"),
                format!("**/Q{i}*.ts"),
                format!("**/src*{i}*"),
            ]
        })
        .collect();
    for ci in [false, true] {
        let opts = CompileOptions::default().case_insensitive(ci);
        for members in [&small[..], &shared, &mixed, &deep, &ends] {
            let union = Glob::union_with(members, opts).unwrap();
            let nfa = Glob::union_with(members, opts.force_nfa(true)).unwrap();
            for path in [
                "a/foo/b",
                "a/xFOOy/b",
                "bar/c",
                "xbarx/c",
                "c/bar",
                "a/baz",
                "a/Qzx",
                "a/qzx",
                "d7/s17x",
                "d7/sa17xb",
                "D7/S17X",
                "d7/t17x",
                "a/w3q",
                "A/W3Q",
                "w3q/a",
                "xbarx",
                "a/src7",
                "a/srcq7",
                "a/SRC7",
                "a/7q.ts",
                "a/q7.ts",
                "a/src7q",
                "a/sr7",
                "a/q7z.ts",
                "a/Q7z.TS",
                "a/s7y/b",
                "a/sa7yb/b",
                "A/S7Y/b",
                "a/s7z/b",
                "a/s7y",
                "t7y/b",
                "T7Y/b",
                "a/t7y/b",
                "t7/y",
            ] {
                let want = nfa.is_match(path.as_bytes());
                assert_eq!(union.is_match(path.as_bytes()), want, "{path} ci={ci}");
            }
        }
    }
    let union =
        Glob::union_with(&shared, CompileOptions::default().case_insensitive(true)).unwrap();
    assert!(union.is_match(b"D7/S17X") && !union.is_match(b"d7/t17x"));
}

// Only the set's bytes are bounded, not how many paths it holds.
#[test]
fn a_union_of_many_file_names_keeps_its_literal_set() {
    let members: Vec<String> = (0..10_000)
        .map(|i| format!("src/m{}/f{i}.ts", i % 100))
        .collect();
    let union = Glob::union(&members).unwrap();
    assert!(
        union.shape().contains("| literals 10000 |"),
        "{}",
        union.shape()
    );
    assert!(union.is_match(b"src/m7/f9907.ts") && !union.is_match(b"src/m7/f9908.ts"));
}

// A union of literals knows exactly what lies below a folder, whatever its
// size: some member starts with the folder and a `/`. The walker finds the
// folders on the way to its named paths this way.
#[test]
fn a_union_of_literals_may_match_below_exactly() {
    let heads = ["a", "ab", "a.b", "é"];
    for size in [1, 6, 400] {
        let members: Vec<String> = (0..size)
            .map(|i| format!("{}/{}/x{i}", heads[i % 4], i % 7))
            .collect();
        for ci in [false, true] {
            let fold = |s: &str| if ci { s.to_lowercase() } else { s.to_string() };
            let opts = CompileOptions::default().case_insensitive(ci);
            let union = Glob::union_with(&members, opts).unwrap();
            for d in [
                "a", "A", "ab", "a.b", "é", "É", "a/4", "a/4/x4", "a/1", "b", "a.", "x",
            ] {
                let below = members
                    .iter()
                    .any(|m| fold(m).starts_with(&(fold(d) + "/")));
                let got = union.match_dir(d.as_bytes()).may_match_below();
                assert_eq!(got, below, "{size} members, ci {ci}, {d}");
            }
        }
    }
}

#[test]
fn a_union_with_a_keyless_member_or_heavy_chains_answers_as_its_members() {
    // One member ends in an in-segment NFA, which gives the index no key:
    // its chain is filed by its head, the others by their keys.
    let classes: Vec<String> = (0..1000).map(|i| format!("[a-z]{i:x}")).collect();
    let mut members: Vec<String> = (0..20).map(|i| format!("d{i}/**/*.x{i}")).collect();
    members.push(format!("big/{{{}}}", classes.join(",")));
    // 64 chains share 2,000 names: past the weight budget, so no chains.
    let heads: Vec<String> = (0..64).map(|i| format!("{i:x}/")).collect();
    let names: Vec<String> = (0..2000).map(|i| format!("n{i}")).collect();
    let shared = format!("{{{}}}*{{{}}}", heads.join(","), names.join(","));
    for (members, paths) in [
        (
            members.iter().map(String::as_str).collect::<Vec<_>>(),
            ["big/q3e7", "big/Q3e7", "big/q3e8", "d3/a/b.x3", "d3/b.x4"],
        ),
        (
            vec![shared.as_str()],
            ["3f/an1999", "3f/n2000", "40/n1", "a/n7", "3f/n19999"],
        ),
    ] {
        let union = Glob::union(&members).unwrap();
        assert!(union.is_match(paths[0].as_bytes()), "{}", paths[0]);
        for path in paths {
            let want = or_oracle(&members, path.as_bytes());
            assert_eq!(union.is_match(path.as_bytes()), want, "{path}");
        }
    }
}

// `{a,b,/}` repeated cuts its segments into glued pieces.
#[test]
fn braces_whose_segments_multiply_compile_as_one() {
    let heavy = "{a,b,/}".repeat(100);
    let member = "{a,b,/}".repeat(28);
    let behind = format!("x/{member}");
    for members in [vec!["a", heavy.as_str()], vec![member.as_str(), &behind]] {
        let union = Glob::union(&members).unwrap();
        for path in ["a", "ab/ba", "x/a/b", "x//", "/a/b/", "abc", "x/ab"] {
            let want = or_oracle(&members, path.as_bytes());
            assert_eq!(union.is_match(path.as_bytes()), want, "{path}");
        }
    }
}

#[test]
fn a_member_error_names_the_member() {
    use std::error::Error;
    let err = Glob::union(["src/**", "lib/**", "lib/[a"]).unwrap_err();
    let GlobError::InMember { index, error } = &err else {
        panic!("{err:?}");
    };
    assert_eq!(*index, 2);
    assert_eq!(**error, GlobError::UnterminatedClass { at: 4 });
    assert_eq!(err.to_string(), format!("pattern 2: {error}"));
    assert!(err.source().is_some());
    // A union of one is still a list; a single pattern is not.
    assert!(matches!(
        Glob::union(["[z-a]"]),
        Err(GlobError::InMember { index: 0, .. })
    ));
    assert!(matches!(
        Glob::new("[z-a]"),
        Err(GlobError::InvalidRange { .. })
    ));
}

// A body given under two spellings matches as that body.
#[test]
fn members_spelled_differently_match_as_one() {
    for (a, b) in [
        ("**", "**/**"),
        ("a/**", "a/**/**"),
        ("/**", "/**/**"),
        ("\\a", "a"),
    ] {
        let union = Glob::union([a, b]).unwrap();
        let single = Glob::new(b).unwrap();
        for path in ["", "a", "a/b", "/a", "/a/b", "x/y"] {
            let path = path.as_bytes();
            assert_eq!(union.is_match(path), single.is_match(path), "{a} {b}");
            assert_eq!(union.match_dir(path), single.match_dir(path), "{a} {b}");
        }
    }
    let folded = Glob::union_with(
        ["Src/A.ts", "src/a.ts", "LIB/b.ts", "x/*.md"],
        CompileOptions::default().case_insensitive(true),
    )
    .unwrap();
    assert!(folded.shape().contains("literals 2"), "{}", folded.shape());
}

// Members apart in one literal merge however deep they lie: 200 names under
// a 17-segment prefix are one set chain, not 200 chains.
#[test]
fn deep_members_apart_in_one_literal_merge() {
    let prefix: String = (0..17).map(|i| format!("p{i}/")).collect();
    let members: Vec<String> = (0..200).map(|i| format!("{prefix}n{i}/*.log")).collect();
    let union = Glob::union(&members).unwrap();
    assert!(union.shape().contains("| chains 1 |"), "{}", union.shape());
    assert!(union.is_match(format!("{prefix}n7/x.log").as_bytes()));
    assert!(!union.is_match(format!("{prefix}n200/x.log").as_bytes()));
}

// A union is a pure OR of positive patterns. The index counts every
// member given, a repeat too.
#[test]
fn negated_members_are_rejected() {
    for (members, index) in [
        (&["a", "!b"][..], 1),
        (&["!foo"][..], 0),
        (&["a", "a", "!b"][..], 2),
    ] {
        assert!(
            matches!(
                Glob::union(members.iter().copied()),
                Err(GlobError::NegatedInUnion { index: i, .. }) if i == index
            ),
            "{members:?}"
        );
    }
}

// Members apart only in the literal segment after a `**` run as one chain
// with a set there, whatever the mix of roots, middles and tails.
#[test]
fn members_that_differ_in_one_segment_match_as_the_members_do() {
    let roots = ["**", "src", "tests", "packages/*", "a/**"];
    let middles = ["node_modules", ".git", "dist", "x", "*.log", "*", "x/y"];
    let tails = ["/**", "", "/*.ts", "/x"];
    let paths: &[&[u8]] = &[
        b"",
        b"x",
        b"dist",
        b"a/dist/x",
        b"a/.git/x",
        b"a/.hidden/x",
        b".x/dist/y",
        b"src/node_modules/y.ts",
        b"src/x/y/x",
        b"src/x/y.ts",
        b"tests/x",
        b"packages/foo/dist/x.js",
        b"packages/dist/x.js",
        b"a/b/c/d.log",
        b"a/b/x/y/x",
    ];
    let mut seed = 0x2545_f491_u32;
    let mut next = |n: usize| {
        seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
        (seed >> 16) as usize % n
    };
    for _ in 0..300 {
        let size = 2 + next(5);
        let members: Vec<String> = (0..size)
            .map(|_| format!("{}/{}{}", roots[next(5)], middles[next(7)], tails[next(4)]))
            .collect();
        let refs: Vec<&str> = members.iter().map(String::as_str).collect();
        for dot in [true, false] {
            let opts = globstar::CompileOptions::default().dot(dot);
            let union = Glob::union_with(&refs, opts).unwrap();
            for path in paths {
                let want = refs
                    .iter()
                    .any(|p| Glob::new_with(p, opts).unwrap().is_match(path));
                assert_eq!(union.is_match(path), want, "{members:?} dot={dot} {path:?}");
            }
        }
    }
}

// Groups of 2, 3, 5 and 10 corpus patterns against the OR of their
// members, on 50 paths spread over the corpus; the picks are
// deterministic, so a failure reproduces.
#[test]
fn corpus_differential_vs_or_oracle() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/corpus");
    let mut all_patterns: BTreeSet<String> = BTreeSet::new();
    let mut all_paths: BTreeSet<String> = BTreeSet::new();
    for entry in fs::read_dir(&dir).unwrap() {
        let p = entry.unwrap().path();
        let name = p.file_name().unwrap().to_string_lossy().into_owned();
        if !name.ends_with(".txt") || name.contains("err") || name.contains("multi") {
            continue;
        }
        let text = fs::read_to_string(&p).unwrap();
        for line in text.lines() {
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            let parts: Vec<&str> = line.split('\t').collect();
            if parts.len() < 3 {
                continue;
            }
            let pattern = parts[0];
            let path = parts[1];
            // Negated rows and rows with flags are out of scope.
            if pattern.starts_with('!') {
                continue;
            }
            if parts.len() >= 4 && !parts[3].trim().is_empty() {
                continue;
            }
            all_patterns.insert(pattern.to_string());
            all_paths.insert(path.to_string());
        }
    }
    let valid: Vec<String> = all_patterns
        .into_iter()
        .filter(|p| Glob::new(p).is_ok())
        .collect();
    let step = all_paths.len() / 50;
    let paths: Vec<String> = all_paths.into_iter().step_by(step).take(50).collect();
    assert!(
        valid.len() >= 50,
        "corpus too small: {} patterns",
        valid.len()
    );

    let mut rng: u64 = 0xDEAD_BEEF;
    let mut next = || {
        rng = rng
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (rng >> 32) as usize
    };
    let mut pick = |n: usize, src: &[String]| -> Vec<String> {
        let mut a: Vec<String> = src.to_vec();
        for i in (1..a.len()).rev() {
            let j = next() % (i + 1);
            a.swap(i, j);
        }
        a.truncate(n);
        a
    };

    for &size in &[2usize, 3, 5, 10] {
        for _ in 0..50 {
            let group = pick(size, &valid);
            let u = Glob::union(group.iter()).unwrap();
            let members: Vec<Glob> = group.iter().map(|p| Glob::new(p).unwrap()).collect();
            for path in &paths {
                let a = u.is_match(path.as_bytes());
                let b = members.iter().any(|m| m.is_match(path.as_bytes()));
                assert_eq!(
                    a, b,
                    "size={size} group={group:?} path={path:?} u={a} oracle={b}"
                );
            }
        }
    }
}

fn big_union(n: usize) -> Vec<String> {
    (0..n)
        .map(|i| {
            let (a, b) = (i % 37, i % 11);
            match i % 7 {
                0 => format!("a{a}/**"),
                1 => format!("**/f{a}.ts"),
                2 => format!("b{b}/a{a}/*"),
                3 => format!("{{a,b}}{a}/f{b}"),
                4 => format!("**/c{a}/**/d{b}"),
                5 => format!("f{a}/**/b{b}"),
                _ => format!("*{a}/a{b}"),
            }
        })
        .collect()
}

#[test]
fn big_unions_agree_with_their_members() {
    let segs = [
        "a3", "b2", "f5.ts", "c7", "d1", "x", "a30", ".a", "b10", "f36",
    ];
    let mut paths: Vec<String> = vec![String::new()];
    for depth in 1..=3 {
        for i in 0..200usize {
            let path: Vec<&str> = (0..depth)
                .map(|k| segs[(i / 10usize.pow(k)) % segs.len()])
                .collect();
            paths.push(path.join("/"));
        }
    }
    for n in [100, 600] {
        let patterns = big_union(n);
        let members: Vec<Glob> = patterns.iter().map(|p| Glob::new(p).unwrap()).collect();
        let union = Glob::union(&patterns).unwrap();
        for path in &paths {
            let path = path.as_bytes();
            let any = |f: &dyn Fn(&Glob) -> bool| members.iter().any(f);
            assert_eq!(
                union.is_match(path),
                any(&|g| g.is_match(path)),
                "{n}: {path:?}"
            );
            let dir = union.match_dir(path);
            assert_eq!(
                dir.matches(),
                any(&|g| g.match_dir(path).matches()),
                "{n}: {path:?}"
            );
            assert_eq!(
                dir.may_match_below(),
                any(&|g| g.match_dir(path).may_match_below()),
                "{n}: {path:?}"
            );
        }
    }
}
