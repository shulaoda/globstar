//! What a pattern compiles to, stage by stage, on the tables the JS
//! suite reads too: its AST (`fixtures/compiler-stages.tsv`) and the
//! shape of its matcher (`fixtures/engine-shapes.tsv`). A slower routing
//! still answers right, so only the shapes see it. And the way back: the
//! pattern `escape` writes for a string, and the parts `split_prefix`
//! cuts a pattern into.

use std::borrow::Cow;
use std::fmt::Write as _;

use globstar::parse::ast::Node;
use globstar::parse::parse;
use globstar::{Glob, escape, split_prefix};

const AST_CASES: &str = include_str!("../../../fixtures/compiler-stages.tsv");
const SHAPE_CASES: &str = include_str!("../../../fixtures/engine-shapes.tsv");

fn bytes(out: &mut String, value: &[u8]) {
    for &b in value {
        match b {
            b'\\' => out.push_str("\\\\"),
            b'(' | b')' | b',' | b'|' | b'[' | b']' => {
                let _ = write!(out, "\\x{b:02x}");
            }
            0x20..=0x7e => out.push(b as char),
            _ => {
                let _ = write!(out, "\\x{b:02x}");
            }
        }
    }
}

fn ast_dump(node: &Node, out: &mut String) {
    match node {
        Node::Concat(children) => {
            out.push_str("C(");
            for (i, child) in children.iter().enumerate() {
                if i != 0 {
                    out.push(',');
                }
                ast_dump(child, out);
            }
            out.push(')');
        }
        Node::Literal(value) => {
            out.push_str("L(");
            bytes(out, value);
            out.push(')');
        }
        Node::Separator => out.push('S'),
        Node::AnyChar => out.push('Q'),
        Node::Star => out.push('T'),
        Node::Globstar => out.push('G'),
        Node::Class(class) => {
            out.push_str(if class.negated { "N(" } else { "K(" });
            for (i, &(lo, hi)) in class.ranges.iter().enumerate() {
                if i != 0 {
                    out.push(',');
                }
                bytes(out, &[lo]);
                if hi != lo {
                    out.push('-');
                    bytes(out, &[hi]);
                }
            }
            out.push(')');
        }
        Node::Brace(branches) => {
            out.push_str("B(");
            for (i, branch) in branches.iter().enumerate() {
                if i != 0 {
                    out.push('|');
                }
                ast_dump(branch, out);
            }
            out.push(')');
        }
    }
}

#[test]
fn parser_matches_shared_golden_cases() {
    for (line_no, line) in AST_CASES.lines().enumerate() {
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let [pattern, expected_ast] = line
            .split('\t')
            .collect::<Vec<_>>()
            .try_into()
            .unwrap_or_else(|_| panic!("bad fixture line {}", line_no + 1));
        let parsed = parse(pattern.as_bytes()).expect("fixture pattern parses");
        let mut actual_ast = String::new();
        ast_dump(&parsed.body, &mut actual_ast);
        assert_eq!(actual_ast, expected_ast, "AST for {pattern:?}");
    }
}

#[test]
fn an_escaped_string_matches_itself_alone() {
    for (text, want) in [
        (r"src/a*[b]{c,d}?.ts", r"src/a\*\[b\]\{c\,d\}\?.ts"),
        (r"!x!", r"\!x!"),
        (r"a\b", if cfg!(windows) { "a/b" } else { r"a\\b" }),
        ("file(1).txt", "file(1).txt"),
        ("é/日本", "é/日本"),
        ("", ""),
    ] {
        assert_eq!(escape(text), want, "{text:?}");
        assert_eq!(
            matches!(escape(text), Cow::Borrowed(_)),
            text == want,
            "{text:?}"
        );
    }
    let brace = Glob::new(&format!("{{{},{}}}", escape("a,b"), escape("}"))).unwrap();
    assert!(brace.is_match(b"a,b") && brace.is_match(b"}") && !brace.is_match(b"a"));

    // Every string of one to three of these characters, against every other.
    let chars = ["a", "/", "*", "?", "\\", "[", "]", "{", "}", ",", "!"];
    let mut texts: Vec<String> = Vec::new();
    let mut last = vec![String::new()];
    for _ in 0..3 {
        last = last
            .iter()
            .flat_map(|s| chars.map(|c| format!("{s}{c}")))
            .collect();
        texts.extend(last.iter().cloned());
    }
    for s in &texts {
        let glob = Glob::new(&escape(s)).unwrap();
        for t in &texts {
            let same = if cfg!(windows) {
                t.replace('\\', "/") == s.replace('\\', "/")
            } else {
                t == s
            };
            assert_eq!(glob.is_match(t.as_bytes()), same, "escape({s:?}) on {t:?}");
        }
    }
}

#[test]
fn a_split_pattern_gives_itself_back() {
    let windows = cfg!(windows);
    for (pattern, negated, prefix, rest) in [
        ("src/**/*.ts", false, "src/", "**/*.ts"),
        ("src/index.ts", false, "src/index.ts", ""),
        ("src/*/", false, "src/", "*/"),
        ("**/*.ts", false, "", "**/*.ts"),
        ("a*/b.ts", false, "", "a*/b.ts"),
        ("../shared/src/*", false, "../shared/src/", "*"),
        ("/*", false, "/", "*"),
        ("{src,lib}/*.ts", false, "", "{src,lib}/*.ts"),
        ("{a}/x/*.ts", false, "{a}/x/", "*.ts"),
        ("{a/*}", false, "{a/", "*}"),
        (r"a\*b/*.ts", false, "a*b/", "*.ts"),
        ("!src/**/*.test.ts", true, "src/", "**/*.test.ts"),
        ("!!src/*.ts", false, "src/", "*.ts"),
        (r"!\!a/*", true, "!a/", "*"),
        ("a/!b*", false, "a/", r"\!b*"),
        ("é/日本/*", false, "é/日本/", "*"),
        (
            r"a\\b/*",
            false,
            if windows { "" } else { r"a\b/" },
            if windows { r"a\\b/*" } else { "*" },
        ),
    ] {
        let s = split_prefix(pattern).unwrap();
        let got = (s.negated, &*s.prefix, &*s.rest);
        assert_eq!(got, (negated, prefix, rest), "{pattern:?}");
    }
    let s = split_prefix("src/**/*.ts").unwrap();
    assert!(matches!(
        (s.prefix, s.rest),
        (Cow::Borrowed(_), Cow::Borrowed(_))
    ));
    let s = split_prefix(r"a\*b/!c*").unwrap();
    assert!(matches!((s.prefix, s.rest), (Cow::Owned(_), Cow::Owned(_))));
    assert_eq!(
        split_prefix("src/[ab"),
        Err(Glob::new("src/[ab").unwrap_err())
    );

    // Every pattern of one to three of these tokens that compiles, on every
    // path of up to three of these characters: the parts give the pattern
    // back, the body is `prefix` and then what `rest` matches, and `rest`
    // is never negated and has no literal head of its own.
    let every = |items: &[&str]| {
        let mut all = vec![String::new()];
        let mut last = vec![String::new()];
        for _ in 0..3 {
            last = last
                .iter()
                .flat_map(|s| items.iter().map(move |c| format!("{s}{c}")))
                .collect();
            all.extend(last.iter().cloned());
        }
        all
    };
    let paths = every(&["a", "b", "/", "*", "!", "{", "}", "\\"]);
    for pattern in every(&[
        "a", "/", "*", "**", "[a]", "{a,b}", "{a}", r"\*", "!", r"\\",
    ]) {
        let Ok(glob) = Glob::new(&pattern) else {
            continue;
        };
        let s = split_prefix(&pattern).unwrap();
        let bang = if s.negated { "!" } else { "" };
        let joined = Glob::new(&format!("{bang}{}{}", escape(&s.prefix), s.rest)).unwrap();
        assert!(!s.rest.starts_with('!'), "{pattern:?}");
        let rest = (!s.rest.is_empty()).then(|| Glob::new(&s.rest).unwrap());
        if rest.is_some() {
            assert_eq!(split_prefix(&s.rest).unwrap().prefix, "", "{pattern:?}");
        }
        for path in &paths {
            let hit = glob.is_match(path.as_bytes());
            assert_eq!(
                joined.is_match(path.as_bytes()),
                hit,
                "{pattern:?} on {path:?}"
            );
            let path = if windows {
                path.replace('\\', "/")
            } else {
                path.clone()
            };
            let in_body = match (path.strip_prefix(&*s.prefix), &rest) {
                (Some(r), Some(rest)) => rest.is_match(r.as_bytes()),
                (Some(r), None) => r.is_empty(),
                (None, _) => false,
            };
            assert_eq!(in_body, hit != s.negated, "{pattern:?} on {path:?}");
        }
    }
}

#[test]
fn patterns_compile_to_their_shapes() {
    let mut rows = 0;
    for line in SHAPE_CASES.lines() {
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let mut fields = line.split('\t');
        let want = fields.next().unwrap();
        let patterns: Vec<&str> = fields.collect();
        let glob = match patterns.as_slice() {
            [one] => Glob::new(one),
            many => Glob::union(many.iter().copied()),
        }
        .unwrap();
        assert_eq!(glob.shape(), want, "{:.60}", patterns.join(" + "));
        rows += 1;
    }
    assert!(rows >= 20, "only {rows} rows");
}

// Past 64 states the graph NFA keeps dense rows while they fit 4 KiB (170
// states) and no position leads to more than 48 literals.
#[test]
fn a_graph_past_64_states_keeps_dense_rows_within_bounds() {
    let lits = |n: usize| -> Vec<String> { (0..n).map(|i| format!("dir{i}/file{i}")).collect() };
    let wilds =
        |n: usize| -> Vec<String> { (0..n).map(|i| format!("src/*{i}/**/?*b{i}/*.ts")).collect() };
    let paths = [
        "",
        "x",
        "dir3",
        "dir3/file3",
        "dir3/file4",
        "dir3/file3/x",
        "dir47/file47",
        "dir48/file48",
        "dir48",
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
    for (members, nfa) in [
        (lits(48), "none"),
        (lits(49), "none"),
        (wilds(55), "wide"),
        (wilds(56), "sparse"),
    ] {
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
