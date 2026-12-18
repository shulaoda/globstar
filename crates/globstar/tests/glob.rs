use globstar::{CompileOptions, Glob};
use std::collections::HashMap;
use std::time::Instant;

/// The best time of the work in `slowness`, in ms, in the debug test build
/// on the machine the bounds below were set on.
const REFERENCE_UNIT_MS: f64 = 52.0;

/// How much slower than that machine this one runs the same debug code
/// now, at least 1, so a bound holds on a slow or busy CI runner too. It
/// is measured just before and just after each timed part, so that the
/// tests running beside it slow it as they slowed the part, and it
/// allocates as a compile does, since a runner can be slower at that than
/// at arithmetic.
fn slowness() -> f64 {
    let start = Instant::now();
    let mut h: u32 = 0;
    for i in 0..5_000_000u32 {
        h = (h ^ i).wrapping_mul(0x9e37_79b1).wrapping_add(h >> 7);
    }
    let mut names: Vec<String> = (0..100_000u32)
        .map(|i| format!("{}/[{:04x}]x", i % 7, i.wrapping_mul(0x9e37_79b1) >> 16))
        .collect();
    names.sort();
    let index: HashMap<&str, usize> = names
        .iter()
        .enumerate()
        .map(|(i, s)| (s.as_str(), i))
        .collect();
    std::hint::black_box((h, index.len()));
    (start.elapsed().as_secs_f64() * 1000.0 / REFERENCE_UNIT_MS).max(1.0)
}

/// A timed part: the slowness just before it, and when it began.
struct Timed(f64, Instant);

fn timed() -> Timed {
    Timed(slowness(), Instant::now())
}

/// The part begun at `start` took less than `bound_ms` on the reference
/// machine, scaled by the larger slowness of the two around it.
fn within(start: Timed, bound_ms: u64, what: &str) {
    let took = start.1.elapsed();
    let slowness = start.0.max(slowness());
    let bound = bound_ms as f64 * slowness;
    assert!(
        took.as_secs_f64() * 1000.0 < bound,
        "{what}: {took:?}, bound {bound:.0} ms at machine slowness {slowness:.1}"
    );
}

#[test]
fn large_shapes_match() {
    let names: Vec<String> = (0..500).map(|i| format!("a{i}")).collect();
    let wide = format!("{{{}}}/**", names.join(","));
    let deep = (0..120)
        .map(|i| format!("d{i}"))
        .collect::<Vec<_>>()
        .join("/")
        + "/*.ts";
    let product = "{a,b}/".repeat(12) + "x";
    assert!(Glob::new(&wide).unwrap().is_match(b"a499/x/y"));
    assert!(!Glob::new(&wide).unwrap().is_match(b"a500/x/y"));
    assert!(
        Glob::new(&deep)
            .unwrap()
            .is_match(deep.replace("*.ts", "x.ts").as_bytes())
    );
    assert!(
        Glob::new(&product)
            .unwrap()
            .is_match(b"a/b/a/b/a/b/a/b/a/b/a/b/x")
    );
    assert!(
        !Glob::new(&product)
            .unwrap()
            .is_match(b"a/b/a/b/a/b/a/b/a/b/a/c/x")
    );
}

// The in-segment closures are built without recursion.
#[test]
fn long_segments_compile_on_a_small_stack() {
    let compile = || {
        let seg = format!("a{}b", "*{,}".repeat(500));
        assert!(Glob::new(&seg).unwrap().is_match(b"axb"));
        let list: Vec<String> = (0..1000).map(|i| format!("*x{i}")).collect();
        let list = format!("d/{{{}}}", list.join(","));
        let g = Glob::new_with(&list, CompileOptions::default().dot(false)).unwrap();
        assert!(g.is_match(b"d/ax999") && !g.is_match(b"d/.x999"));
    };
    let small = std::thread::Builder::new().stack_size(256 << 10);
    small.spawn(compile).unwrap().join().unwrap();
}

// About 3,500 in-segment states: past the closure budget.
#[test]
fn huge_segments_match_without_kept_closures() {
    let list: Vec<String> = (0..600).map(|i| format!("*x{i}")).collect();
    let list = format!("d/{{{}}}", list.join(","));
    for (dot, name, want) in [
        (true, "abx123", true),
        (true, "x599", true),
        (true, "x600", false),
        (true, "ax5b", false),
        (true, ".x5", true),
        (false, ".x5", false),
        (false, "a.x5", true),
    ] {
        let g = Glob::new_with(&list, CompileOptions::default().dot(dot)).unwrap();
        let path = format!("d/{name}");
        assert_eq!(g.is_match(path.as_bytes()), want, "{path} dot={dot}");
    }
}

// 18,000 states, two of them active.
#[test]
fn wide_graphs_step_by_what_is_active() {
    let g = Glob::new(&("{a/,b/}".repeat(9000) + "x")).unwrap();
    let path = "a/".repeat(100) + "x";
    let start = timed();
    for _ in 0..100 {
        assert!(!g.is_match(path.as_bytes()));
    }
    within(start, 2000, "100 misses");
}

// Braces with a `**/` side by side chain their globstars: a few edges per
// brace, and a path pays per segment for the states, not their square.
#[test]
fn side_by_side_globstar_braces_stay_linear() {
    let path = "a/".repeat(16) + "x";
    for unit in ["{**,a}/", "{**,*}/"] {
        let start = timed();
        let g = Glob::new(&(unit.repeat(8192) + "x")).unwrap();
        assert!(g.is_match(path.as_bytes()), "{unit}");
        assert!(g.match_dir(path.as_bytes()).matches(), "{unit}");
        within(start, 2000, unit);
    }
}

// Branches that may be empty, side by side, let each segment follow every
// one before it; those share a join node, so no segment walks a successor
// list as long as the pattern.
#[test]
fn edges_that_multiply_stay_linear() {
    for (pattern, path) in [
        ("{,/**/a}".repeat(800) + "/x", "/a".repeat(400) + "/x"),
        ("{a/,}".repeat(800) + "x", "a/".repeat(800) + "x"),
    ] {
        let start = timed();
        let g = Glob::new(&pattern).unwrap();
        within(start, 1000, "compile");
        let start = timed();
        assert!(g.is_match(path.as_bytes()), "{}", &pattern[..8]);
        let dir = &path[..path.rfind('/').unwrap()];
        assert!(
            g.match_dir(dir.as_bytes()).may_match_below(),
            "{}",
            &pattern[..8]
        );
        within(start, 2000, "match and match_dir");
    }
}

// The all-below proof feeds at most 64 wildcard-only segments, and a
// chain's tail tokens are budgeted.
#[test]
fn match_dir_stays_cheap_on_long_wildcard_chains() {
    let union = Glob::union(["**".to_string(), format!("**/{}x", "*/".repeat(16_000))]).unwrap();
    let chain = Glob::new(&format!("**/{}*", "*/".repeat(32_000))).unwrap();
    let deep = "a/".repeat(32_000) + "a";
    let start = timed();
    let shallow = union.match_dir(b"a");
    let long = chain.match_dir(deep.as_bytes());
    within(start, 2000, "match_dir");
    assert!(shallow.matches() && shallow.may_match_below());
    assert!(long.matches() && long.may_match_below());
}

// Whether a run of `{?,}` takes every name is found in one pass over its
// states, for a whole segment at compile time and for a cut one at each
// all-below proof.
#[test]
fn wildcard_lengths_cost_one_pass() {
    let start = timed();
    assert!(Glob::new(&"{?,}".repeat(16_000)).unwrap().is_match(b"abc"));
    let cut = format!(
        "{{x/,y/*,zz}}{}/d/{}*{{/**,*}}",
        "a".repeat(9_000),
        "{,?}".repeat(13_000)
    );
    let g = Glob::new(&cut).unwrap();
    let dir = format!("x/{}/d", "a".repeat(9_000));
    for _ in 0..100 {
        assert!(g.match_dir(dir.as_bytes()).matches_all_below());
    }
    within(start, 2000, "compile and match_dir");
}

// Past the copy room a brace cuts the segment before it, and when the
// brace may be empty, a join stands between that segment and the end.
// With every brace left empty the pattern is `k/`, which names `k`.
#[test]
fn a_folder_named_through_a_join_after_a_cut_matches() {
    let g = Glob::new(&format!("k/{}{{,/}}", "{/,a,}".repeat(40))).unwrap();
    assert!(g.shape().contains("nfa sparse"), "{}", g.shape());
    assert_eq!(g.match_dir(b"k"), globstar::DirMatch::DescendAndMatch);
}

// A suffix product is counted before it is built: one that a class
// after it refuses costs what one refused at once does.
#[test]
fn a_refused_suffix_product_is_not_built() {
    let names: Vec<String> = (0..32).map(|i| format!("b{i}")).collect();
    let brace = format!("{{{}}}", names.join(","));
    let tail = "x".repeat(100);
    let last = vec![format!("*{brace}{brace}{tail}[ab]"); 100].join("/");
    let first = vec![format!("*[ab]{brace}{brace}{tail}"); 100].join("/");
    let least = |pattern: &str| {
        let once = || {
            let start = Instant::now();
            Glob::new(pattern).unwrap();
            start.elapsed()
        };
        (0..5).map(|_| once()).min().unwrap()
    };
    let (last, first) = (least(&last), least(&first));
    assert!(last < first * 2, "{last:?} against {first:?}");
}

// In bytes, not chars.
#[test]
fn the_length_limit_is_exact() {
    use globstar::error::MAX_PATTERN_LEN;
    assert!(Glob::new(&"a".repeat(MAX_PATTERN_LEN)).is_ok());
    assert_eq!(
        Glob::new(&"a".repeat(MAX_PATTERN_LEN + 1)).unwrap_err(),
        globstar::GlobError::TooLong {
            len: MAX_PATTERN_LEN + 1,
            max: MAX_PATTERN_LEN
        }
    );
    assert!(Glob::new(&"é".repeat(MAX_PATTERN_LEN / 2)).is_ok());
    assert!(Glob::new(&("é".repeat(MAX_PATTERN_LEN / 2) + "a")).is_err());
}

#[test]
fn errors_display_and_matchers_dispatch() {
    let err = Glob::new("src/[a").unwrap_err();
    assert_eq!(
        err.to_string(),
        "unterminated character class at byte 4: no `]` before a `/` or the end of the pattern"
    );
    let m: &dyn globstar::Matcher = &Glob::new("src/**/*.ts").unwrap();
    assert!(m.is_match(b"src/a/b.ts"));
    assert!(!m.match_dir(b"lib").matches() && !m.match_dir(b"lib").may_match_below());
    assert_eq!(m.static_prefixes(), vec![b"src".to_vec()]);
}

#[test]
fn case_counts_by_default_and_paths_are_raw_bytes() {
    assert!(!Glob::new("*.TXT").unwrap().is_match(b"a.txt"));
    assert!(Glob::new("a?b").unwrap().is_match(b"a\xffb"));
    assert!(Glob::new("*").unwrap().is_match(b"\xc3"));
}

// A byte outside every UTF-8 encoding is a character of its own: `?` and
// a negated class take it, a positive class never does (GLOB_SPEC §2.1).
#[test]
fn a_byte_outside_utf8_is_a_character_of_its_own() {
    let takes = |pattern: &str, path: &[u8]| Glob::new(pattern).unwrap().is_match(path);
    // `中` is e4 b8 ad: a cut-off encoding is one character per byte.
    assert!(takes("a??b", b"a\xe4\xb8b"));
    assert!(!takes("a?b", b"a\xe4\xb8b"));
    assert!(takes("?\u{4e2d}", b"\xe4\xe4\xb8\xad"));
    assert!(takes("[!x]?", b"\xff\xe4\xb8\xad"));
    assert!(!takes("[\u{80}-\u{10ffff}]", b"\xff"));
    assert!(!takes("[\u{ff}]", b"\xff"));
    assert!(takes("[!\u{ff}]", b"\xff"));
    assert!(takes("*?", b"\x80\x80"));
    assert!(!takes("???", b"\xc3\xa9\x80"));
    assert!(takes("??", b"\xc3\xa9\x80"));
}

// `at` is where the range starts, not where the class opens.
#[test]
fn invalid_range_points_at_the_range() {
    let err = Glob::new("src/[abcz-a].ts").unwrap_err();
    assert_eq!(
        err,
        globstar::GlobError::InvalidRange {
            at: 8,
            low: 'z',
            high: 'a'
        }
    );
    assert!(err.to_string().contains("at byte 8"), "{err}");
    let space = Glob::new("[~- ]").unwrap_err().to_string();
    assert!(space.contains("`~-\\x20`"), "{space}");
    let wide = Glob::new("[\u{9fa5}-\u{4e00}]").unwrap_err().to_string();
    assert!(wide.contains("`\u{9fa5}-\u{4e00}` at byte 1"), "{wide}");
}

#[test]
fn glob_debug_is_short() {
    let names: Vec<String> = (0..50).map(|i| format!("src/m{i}/**/*.ts")).collect();
    let text = format!("{:?}", Glob::union(&names).unwrap());
    assert_eq!(text, r#"Glob { engine: "Segment", negated: false }"#);
}

// `fixtures/static-prefixes.tsv`: the patterns, `=>`, the sorted
// prefixes. One pattern is `Glob::new`; more are a union.
#[test]
fn static_prefixes_match_the_shared_rows() {
    for line in include_str!("../../../fixtures/static-prefixes.tsv").lines() {
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let cols: Vec<&str> = line.split('\t').collect();
        let at = cols.iter().position(|c| *c == "=>").expect("a `=>` column");
        let (patterns, want) = (&cols[..at], &cols[at + 1..]);
        let glob = match patterns {
            [p] => Glob::new(p),
            ps => Glob::union(ps.iter().copied()),
        }
        .unwrap();
        let got: Vec<String> = glob
            .static_prefixes()
            .into_iter()
            .map(|p| String::from_utf8(p).unwrap())
            .collect();
        assert_eq!(got, want, "{patterns:?}");
    }
    let ci = CompileOptions::default().case_insensitive(true);
    let glob = Glob::new_with("Src/*.ts", ci).unwrap();
    assert_eq!(glob.static_prefixes(), vec![b"Src".to_vec()]);
}

#[test]
fn prefix_expansion_stays_within_the_budget() {
    let prefixes = |p: &str| Glob::new(p).unwrap().static_prefixes();
    // Eight doubling braces give 256 heads; sixteen pass the budget, and
    // nothing whole is literal before them.
    assert_eq!(prefixes(&("{a,b}".repeat(8) + "/x")).len(), 256);
    assert_eq!(prefixes(&("{a,b}".repeat(16) + "/x")), vec![b"".to_vec()]);
    // A brace before a long literal copies it while the budget lasts, then
    // cuts the rest at their last whole segment.
    let branches: Vec<String> = (0..1000).map(|i| format!("b{i}")).collect();
    let pattern = format!("{{{}}}/{}", branches.join(","), "z".repeat(20_000));
    let p = prefixes(&pattern);
    assert_eq!(p.len(), 1000);
    let bytes: usize = p.iter().map(Vec::len).sum();
    assert!(bytes <= 4 * pattern.len(), "{bytes} bytes of prefixes");
    // A head costs the bytes read to reach it: a file list keeps its heads;
    // 4,096 names behind a 16 KB folder pass 64 budgets and keep the folder.
    let files: Vec<String> = (0..4000)
        .map(|i| format!("packages/foo/src/components/xyz/Comp{i:04}.tsx"))
        .collect();
    assert_eq!(Glob::union(&files).unwrap().static_prefixes().len(), 4000);
    let names: Vec<String> = (0..4096).map(|i| format!("{i:x}")).collect();
    let folder = "x".repeat(16_384);
    let p = prefixes(&format!("{folder}/{{{}}}", names.join(",")));
    assert!(p == [folder.as_bytes()], "{} prefixes", p.len());
}

// 30,000 items over 65,000 bytes, and 20,000 characters over 20,000.
#[test]
fn a_long_class_costs_one_lookup_per_character() {
    let glob = Glob::new(&format!("*[{}]", "b".repeat(30_000))).unwrap();
    let path = "a".repeat(65_000);
    let start = timed();
    assert!(!glob.is_match(path.as_bytes()));
    assert!(glob.is_match(format!("{path}b").as_bytes()));
    within(start, 300, "two matches");
    let members: String = ('\u{4e00}'..).step_by(2).take(20_000).collect();
    let glob = Glob::new(&format!("*[{members}]")).unwrap();
    let path = "\u{4e01}".repeat(20_000);
    let start = timed();
    assert!(!glob.is_match(path.as_bytes()));
    assert!(glob.is_match(format!("{path}\u{4e00}").as_bytes()));
    within(start, 300, "two matches of characters");
}

// Under `case_insensitive` a class takes the cases of a whole range at a
// time, so 65,000 bytes of ranges, or of classes, compile fast.
#[test]
fn a_long_class_folds_case_fast() {
    let ci = CompileOptions::default().case_insensitive(true);
    let start = timed();
    let glob = Glob::new_with(&format!("[{}]", "Ꭰ-Ᏼ".repeat(9_300)), ci).unwrap();
    assert!(glob.is_match("ꭰ".as_bytes()));
    let glob = Glob::new_with(&"[À-𞥃]".repeat(7_222), ci).unwrap();
    assert!(glob.is_match("é".repeat(7_222).as_bytes()));
    within(start, 300, "two compiles");
}

// Under `dot=false` the second globstar's dot check reads the middle once,
// not once per place the block is tried.
#[test]
fn a_block_between_globstars_reads_the_middle_once() {
    let glob = Glob::new_with("**/x/**/y", CompileOptions::default().dot(false)).unwrap();
    let middle = "x/".repeat(32_000);
    let start = timed();
    assert!(!glob.is_match(format!("{middle}.h/y").as_bytes()));
    assert!(glob.is_match(format!("{middle}y").as_bytes()));
    within(start, 300, "two matches");
}

// Long members alike in every segment yet never the same are left apart,
// not read once per segment.
#[test]
fn a_union_of_long_members_alike_in_every_segment_compiles_fast() {
    let middle = "a/".repeat(16_000);
    let few = vec![
        format!("*/{middle}x/p"),
        format!("*/{middle}y/q"),
        "z".into(),
    ];
    let many: Vec<String> = (0..16)
        .map(|i| format!("*/m{i:02}/{}n{i:02}", "a/".repeat(2000)))
        .chain(["Q".into()])
        .collect();
    for (members, hit, miss) in [
        (few, format!("b/{middle}x/p"), format!("b/{middle}x/q")),
        (
            many,
            format!("b/m03/{}n03", "a/".repeat(2000)),
            "b/m03/n04".into(),
        ),
    ] {
        let start = timed();
        let union = Glob::union(&members).unwrap();
        within(start, 300, "union");
        assert!(union.is_match(hit.as_bytes()) && !union.is_match(miss.as_bytes()));
    }
}

#[test]
fn long_shared_prefixes_build_in_linear_time() {
    let (x, y) = ("a/".repeat(32_000) + "x", "a/".repeat(32_000) + "y");
    let start = timed();
    let union = Glob::union([&x, &y]).unwrap();
    within(start, 2000, "union");
    assert!(union.is_match(x.as_bytes()) && union.is_match(y.as_bytes()));
    assert!(!union.is_match(("a/".repeat(32_000) + "z").as_bytes()));
}

// The graph walk finds a union's groups by all they hold, not by comparing
// each member with every one before.
#[test]
fn members_apart_only_in_a_class_or_brace_compile_fast() {
    let side = |i: usize| ["a", "b"][i % 2];
    let list = |form: &dyn Fn(usize) -> String| -> Vec<String> {
        (0..32_768).map(form).chain(["c/d".into()]).collect()
    };
    for (members, hit) in [
        (list(&|i| format!("{}/[{i:04x}]x", side(i))), "b/3x"),
        (list(&|i| format!("{}/{{{i:04x},q}}x", side(i))), "b/qx"),
        (list(&|i| format!("**/[{i:04x}].log")), "x/3.log"),
    ] {
        let start = timed();
        let union = Glob::union(&members).unwrap();
        within(start, 1000, hit);
        assert!(union.is_match(hit.as_bytes()) && !union.is_match(b"b/zzx"));
    }
}

// No segment is copied into a brace of 40,000 empty branches, and none of
// them onto another.
#[test]
fn groups_holding_huge_braces_compile_quickly() {
    let core = |n: usize, m: usize| {
        let classes: Vec<String> = (0..n)
            .map(|i| {
                let (a, b) = (b'a' + (i / 26) as u8, b'A' + (i % 26) as u8);
                format!("/[{}{}]", a as char, b as char)
            })
            .collect();
        format!("{{{}}}{{{}}}", classes.join(","), ",".repeat(m))
    };
    let nested = (0..30).fold(core(60, 40_000), |p, i| format!("{{{p},/z{i}}}"));
    for (members, hits, misses) in [
        (
            vec![
                format!("p{}{{y,z/}}", core(650, 40_000)),
                format!("q{}{{y,z/}}", core(650, 40_000)),
            ],
            ["p/ay", "q/bz/"],
            ["p/!y", "p/ay/", "q/bZz/"],
        ),
        (
            vec![nested + "{y,/q}"],
            ["/ay", "/z3/q"],
            ["/aAy", "/z3y/q", "/a"],
        ),
    ] {
        let start = timed();
        let union = Glob::union(&members).unwrap();
        within(start, 500, &format!("{} members", members.len()));
        for hit in hits {
            assert!(union.is_match(hit.as_bytes()), "{hit}");
        }
        for miss in misses {
            assert!(!union.is_match(miss.as_bytes()), "{miss}");
        }
    }
}

#[test]
fn a_run_after_a_long_list_reads_it_once() {
    let heads: Vec<String> = (0..11).map(|i| format!("p{i}/")).collect();
    let names: Vec<String> = (0..6000).map(|i| format!("{i:x}")).collect();
    let run = "[x]a".repeat(5000);
    let pattern = format!("{{{}}}{run}{{{}}}", heads.join(","), names.join(","));
    let start = timed();
    let glob = Glob::new(&pattern).unwrap();
    within(start, 300, "compile");
    let path = format!("p3/{}176f", "xa".repeat(5000));
    assert!(glob.is_match(path.as_bytes()));
}

// The chain index searches a last segment for the first 16 bytes of a
// member's literal at most; the walk checks the rest.
#[test]
fn a_long_infix_is_searched_for_its_start() {
    let lit = "a".repeat(400);
    let members: Vec<String> = (0..16).map(|i| format!("*{lit}q{i}*")).collect();
    let far = "a".repeat(65_536);
    for ci in [false, true] {
        let opts = CompileOptions::default().case_insensitive(ci);
        let union = Glob::union_with(&members, opts).unwrap();
        let start = timed();
        assert!(!union.is_match(far.as_bytes()));
        within(start, 500, &format!("ci={ci}"));
        assert!(union.is_match(format!("{lit}q3").as_bytes()));
        assert!(!union.is_match(format!("{}q3", &lit[1..]).as_bytes()));
    }
}

// An escaped `\` is a literal no segment holds (GLOB_SPEC §4.2): its
// expansion seeds nothing, and `match_dir` prunes where it is next.
#[cfg(windows)]
#[test]
fn an_escaped_backslash_is_dead_on_windows() {
    let union = Glob::union(["src\\\\sub/*.ts", "src/sub/*.ts"]).unwrap();
    assert_eq!(union.static_prefixes(), [b"src/sub".to_vec()]);
    assert!(
        Glob::new("src\\\\sub/*.ts")
            .unwrap()
            .static_prefixes()
            .is_empty()
    );
    let dead = Glob::new("a/b\\\\c/*.ts").unwrap();
    assert_eq!(dead.match_dir(b"a"), globstar::DirMatch::Pruned);
    assert!(Glob::new("a\\\\b").unwrap().static_prefixes().is_empty());
}

// A directory's path may hold `\` as its separator (GLOB_SPEC §2.2).
#[cfg(windows)]
#[test]
fn match_dir_takes_a_backslash_as_a_separator_on_windows() {
    use globstar::DirMatch;
    let ts = Glob::new("src/**/*.ts").unwrap();
    assert_eq!(ts.match_dir(b"src\\a"), DirMatch::Descend);
    assert_eq!(
        Glob::new("a/b").unwrap().match_dir(b"a\\b"),
        DirMatch::Match
    );
    let all = Glob::new_with("a/**", CompileOptions::default().dot(false)).unwrap();
    assert_eq!(all.match_dir(b"a\\"), DirMatch::DescendAndMatch);
    let star = Glob::new("src/*").unwrap();
    assert_eq!(star.match_dir(b"src/\\"), DirMatch::Descend);
}
