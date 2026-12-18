//! `Walk` against temporary trees, through the public API only.

use globstar_walk::{Walk, WalkError, WalkOptions};
use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

/// Serializes the tests that change the process's current directory.
static CWD_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

struct TmpTree {
    root: PathBuf,
}

impl TmpTree {
    fn new(tag: &str, files: &[&str]) -> Self {
        let mut root = std::env::temp_dir();
        let pid = std::process::id();
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        root.push(format!("glob-walker-test-{tag}-{pid}-{nanos}"));
        fs::create_dir_all(&root).expect("create tmp root");
        let tree = Self { root };
        for file in files {
            tree.touch(file);
        }
        tree
    }

    /// The file `rel` and its folders; a `rel` that ends in `/` is a folder.
    fn touch(&self, rel: &str) {
        let p = self.root.join(rel);
        if rel.ends_with('/') {
            fs::create_dir_all(&p).expect("create dir");
            return;
        }
        if let Some(parent) = p.parent() {
            fs::create_dir_all(parent).expect("create parent");
        }
        fs::File::create(&p).expect("create file");
    }

    fn root(&self) -> &Path {
        &self.root
    }

    fn walk_with(&self, patterns: &[&str], opts: WalkOptions) -> BTreeSet<String> {
        collect_rel(Walk::from_patterns(patterns, opts).unwrap(), &self.root)
    }

    fn walk(&self, patterns: &[&str]) -> BTreeSet<String> {
        self.walk_with(patterns, WalkOptions::new(&self.root))
    }
}

impl Drop for TmpTree {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

/// A link at `link` to `target`, or false where the system makes none
/// (Windows without the privilege), where the test returns. Windows types
/// a link as it makes it: a folder link when the target is a folder now.
fn symlink(target: impl AsRef<Path>, link: impl AsRef<Path>) -> bool {
    let (target, link) = (target.as_ref(), link.as_ref());
    #[cfg(unix)]
    let made = std::os::unix::fs::symlink(target, link);
    // Windows does not resolve a relative target written with `/`, so it is
    // written with `\`, as Node's `fs.symlink` does.
    #[cfg(windows)]
    let target = PathBuf::from(target.to_str().unwrap().replace('/', "\\"));
    #[cfg(windows)]
    let made = if link.parent().unwrap().join(&target).is_dir() {
        std::os::windows::fs::symlink_dir(&target, link)
    } else {
        std::os::windows::fs::symlink_file(&target, link)
    };
    match made {
        Ok(()) => true,
        Err(e) if cfg!(windows) && e.raw_os_error() == Some(1314) => false,
        Err(e) => panic!("link {link:?} -> {target:?}: {e}"),
    }
}

fn set(items: &[&str]) -> BTreeSet<String> {
    items.iter().map(|s| s.to_string()).collect()
}

/// The yielded paths relative to `root`, each checked against its
/// absolute path.
fn collect_rel(walker: Walk, root: &Path) -> BTreeSet<String> {
    walker
        .map(|r| r.expect("no walker error in test"))
        .map(|e| {
            assert_eq!(e.path(), root.join(&*e.relative()), "{}", e.relative());
            e.relative().into_owned()
        })
        .collect()
}

fn invalid(err: &WalkError) -> (&str, &str, Option<&globstar::GlobError>) {
    match err {
        WalkError::InvalidPattern {
            pattern,
            reason,
            source,
        } => (pattern, reason, source.as_ref()),
        _ => panic!("expected InvalidPattern, got {err:?}"),
    }
}

/// Seeds at literal heads and at every brace branch, unions, `!` parity,
/// folders that match, and the options forwarded to the matcher.
#[test]
fn walker_answers() {
    let mut files = vec![
        "README.md",
        "package.json",
        "tsconfig.json",
        "main.js",
        "main.min.js",
        "src/main.rs",
        "src/lib.rs",
        "src/gen.rs",
        "src/notes.md",
        "src/main.ts",
        "src/cli/run.rs",
        "src/cli/commands/build.rs",
        "src/components/button.ts",
        "src/!(bundle.min).js",
        "src/app.js",
        "tests/smoke.rs",
        "tests/smoke.ts",
        "lib/vendored.rs",
        "node_modules/pkg/index.ts",
        "node_modules/pkg/package.json",
        "node_modules/deep/nested/b.ts",
        "dist/bundle.min.js",
        "crates/core/src/lib.rs",
        "crates/core/src/engine/mod.rs",
        "crates/core/tests/integration.rs",
        "crates/cli/src/main.rs",
        "a/b/c/d/e/f/g/h/leaf.rs",
        "a/b/c/d/shallow.rs",
        "a/shallow.rs",
        "target/debug/main",
        "dots/.env",
        "dots/main.rs",
        "case/Main.TS",
        "case/LIB.ts",
        "empty/",
    ];
    let flat: Vec<String> = (0..100).map(|i| format!("flat/item_{i}.txt")).collect();
    files.extend(flat.iter().map(String::as_str));
    files.push("flat/README.md");
    let t = TmpTree::new("answers", &files);
    let rows: &[(&[&str], &[&str])] = &[
        (&["src/main.rs"], &["src/main.rs"]),
        (&["src/nothere.rs"], &[]),
        (&["nothere/**/*.rs"], &[]),
        (&["empty/**/*.rs"], &[]),
        (&[], &[]),
        // A member with no literal head walks from the root.
        (
            &["package.json", "*.md", "src/*.rs"],
            &[
                "README.md",
                "package.json",
                "src/gen.rs",
                "src/lib.rs",
                "src/main.rs",
            ],
        ),
        (&["src/*.rs"], &["src/gen.rs", "src/lib.rs", "src/main.rs"]),
        (
            &["src/**/*.rs"],
            &[
                "src/cli/commands/build.rs",
                "src/cli/run.rs",
                "src/gen.rs",
                "src/lib.rs",
                "src/main.rs",
            ],
        ),
        (
            &["*.{json,md}"],
            &["README.md", "package.json", "tsconfig.json"],
        ),
        // Literals that share a suffix are each seeded whole.
        (
            &["{package,tsconfig}.json"],
            &["package.json", "tsconfig.json"],
        ),
        (
            &["package.json", "tsconfig.json"],
            &["package.json", "tsconfig.json"],
        ),
        (
            &["{src,tests}/*.rs"],
            &["src/gen.rs", "src/lib.rs", "src/main.rs", "tests/smoke.rs"],
        ),
        (
            &["src/*.rs", "tests/*.rs"],
            &["src/gen.rs", "src/lib.rs", "src/main.rs", "tests/smoke.rs"],
        ),
        (
            &["README.md", "src/*.ts", "tests/*.ts"],
            &["README.md", "src/main.ts", "tests/smoke.ts"],
        ),
        (
            &["src/**/*.ts", "node_modules/**/package.json"],
            &[
                "node_modules/pkg/package.json",
                "src/components/button.ts",
                "src/main.ts",
            ],
        ),
        (
            &["crates/*/src/**/*.rs", "crates/*/tests/**/*.rs"],
            &[
                "crates/cli/src/main.rs",
                "crates/core/src/engine/mod.rs",
                "crates/core/src/lib.rs",
                "crates/core/tests/integration.rs",
            ],
        ),
        (
            &["a/**/*.rs"],
            &[
                "a/b/c/d/e/f/g/h/leaf.rs",
                "a/b/c/d/shallow.rs",
                "a/shallow.rs",
            ],
        ),
        (&["**/*.min.js"], &["dist/bundle.min.js", "main.min.js"]),
        // `!` past the start is a literal byte: no extglob.
        (&["src/!(*.min).js"], &["src/!(bundle.min).js"]),
        (&["*.js", "!(*.min).js"], &["main.js", "main.min.js"]),
        // Leading `!`s route by parity: odd ignores, even selects.
        (&["!main.js"], &[]),
        (&["!!main.js"], &["main.js"]),
        (&["*.js", "!!!main.js"], &["main.min.js"]),
        // A folder is not yielded, even one that matches.
        (&["src/components"], &[]),
        (&["target"], &[]),
        (&["dots/*"], &["dots/main.rs"]),
        (&["case/*.ts"], &["case/LIB.ts"]),
    ];
    for &(patterns, expected) in rows {
        assert_eq!(t.walk(patterns), set(expected), "{patterns:?}");
    }
    let flat: Vec<&str> = flat.iter().map(String::as_str).collect();
    assert_eq!(t.walk(&["flat/*.txt"]), set(&flat));

    let with = |patterns: &[&str], change: fn(&mut WalkOptions)| {
        let mut opts = WalkOptions::new(t.root());
        change(&mut opts);
        t.walk_with(patterns, opts)
    };
    assert_eq!(
        with(&["dots/*"], |o| o.dot = true),
        set(&["dots/.env", "dots/main.rs"])
    );
    assert_eq!(
        with(&["case/*.ts"], |o| o.case_insensitive = true),
        set(&["case/LIB.ts", "case/Main.TS"])
    );
    assert_eq!(
        with(&["src/*.rs"], |o| o.ignore = vec!["**/gen.rs".into()]),
        set(&["src/lib.rs", "src/main.rs"])
    );
    assert_eq!(
        with(&["**/*.ts"], |o| o.ignore =
            vec!["**/node_modules/**".into()]),
        set(&[
            "case/LIB.ts",
            "src/components/button.ts",
            "src/main.ts",
            "tests/smoke.ts"
        ])
    );
}

// The bad member is named, not the whole list, which comma-joined could
// read as one valid pattern (`a/{b,c/**}`).
#[test]
fn walker_invalid_member_of_a_list_is_named() {
    let t = TmpTree::new("list_bad", &[]);
    let err = Walk::from_patterns(["src/**/*.{ts,tsx}", "lib/[abc"], t.root()).unwrap_err();
    let (pattern, reason, _) = invalid(&err);
    assert_eq!(pattern, "lib/[abc");
    assert!(
        reason.contains("unterminated character class at byte 4"),
        "{reason}"
    );
    let err = Walk::new(
        "*.rs",
        WalkOptions {
            ignore: vec!["a/{b".into(), "c/**".into()],
            ..WalkOptions::new(t.root())
        },
    )
    .unwrap_err();
    assert_eq!(invalid(&err).0, "a/{b");
    // Found from the core's member index, not by compiling each member
    // again.
    let mut members: Vec<String> = (0..5000)
        .map(|i| format!("{}{{**,a}}/f{i}", "{**,a}{/,b}".repeat(4)))
        .collect();
    members[4321] = "lib/[abc".into();
    let start = std::time::Instant::now();
    let err = Walk::from_patterns(&members, t.root()).unwrap_err();
    assert!(start.elapsed().as_millis() < 500, "{:?}", start.elapsed());
    assert_eq!(invalid(&err).0, members[4321]);
    assert!(err.to_string().len() < 400, "{err}");
}

#[test]
fn walker_relative_cwd_is_resolved_when_built() {
    let _guard = CWD_LOCK.lock().expect("cwd lock poisoned");
    let t1 = TmpTree::new("locked_t1", &["only_in_t1.rs", "other.md"]);
    let t2 = TmpTree::new("locked_t2", &["only_in_t2.rs"]);
    let orig = std::env::current_dir().expect("save cwd");
    std::env::set_current_dir(t1.root()).expect("chdir into t1");
    let here = std::env::current_dir().expect("cwd");
    let walker = Walk::new("*.rs", WalkOptions::default()).expect("construct walker");
    std::env::set_current_dir(t2.root()).expect("chdir into t2");
    let paths: Vec<PathBuf> = walker
        .map(|r| r.expect("no walker error in test").into_path())
        .collect();
    std::env::set_current_dir(&orig).expect("restore cwd");
    assert_eq!(paths, [here.join("only_in_t1.rs")]);
}

// WALKER_SPEC §4.3: a pattern is relative to `cwd`, so one that starts
// with `/` is refused rather than read as `cwd/...` or as an absolute path.
#[test]
fn walker_refuses_a_leading_slash() {
    let t = TmpTree::new("leading_slash", &["x.ts"]);
    let outside = format!("{}/*.ts", t.root().display());
    let mut patterns = vec!["/x.ts", "//x.ts", "/", "//", "!/x.ts", "!!/x.ts"];
    // A Windows absolute path starts with its drive, not with `/`.
    if cfg!(unix) {
        patterns.push(&outside);
    }
    for p in patterns {
        let err = Walk::from_patterns(["**", p], t.root()).unwrap_err();
        let (pattern, _, source) = invalid(&err);
        assert_eq!(pattern, p);
        assert!(source.is_none());
        assert!(err.to_string().contains("cannot start with `/`"), "{err}");
    }
    let opts = WalkOptions {
        ignore: vec!["/x.ts".to_string()],
        ..WalkOptions::new(t.root())
    };
    let err = Walk::new("**", opts).unwrap_err();
    assert_eq!(invalid(&err).0, "/x.ts");
}

#[test]
fn dir_entry_depth_tracks_descent() {
    let t = TmpTree::new("depth", &["a.rs", "b/c.rs", "b/d/e.rs"]);
    let mut depths: Vec<usize> = Walk::new("**/*.rs", t.root())
        .unwrap()
        .map(|r| r.expect("no walker error").depth())
        .collect();
    depths.sort_unstable();
    assert_eq!(depths, vec![1, 2, 3]);
}

#[test]
fn dir_entry_file_name_returns_leaf() {
    let t = TmpTree::new("leaf_name", &["nested/deeply/target.txt"]);
    let entry = Walk::new("**/target.txt", t.root())
        .unwrap()
        .next()
        .expect("at least one entry")
        .expect("no walker error");
    assert_eq!(entry.file_name(), "target.txt");
}

#[test]
fn dir_entry_metadata_succeeds_for_regular_file() {
    let t = TmpTree::new("meta_smoke", &[]);
    let path = t.root().join("hello.txt");
    fs::write(&path, b"hi there").expect("write file");
    let entry = Walk::new("*.txt", t.root())
        .unwrap()
        .next()
        .expect("at least one entry")
        .expect("no walker error");
    let md = entry.metadata().expect("metadata ok");
    assert!(md.is_file());
    assert_eq!(md.len(), b"hi there".len() as u64);
}

// WALKER_SPEC §8.1: files only. A pattern that matches a folder by its name
// selects none, nor does a brace branch that ends in `/` (§4.3), and a link to
// a folder is walked like the folder.
#[test]
fn walker_yields_files_only() {
    let t = TmpTree::new("files_only", &["README", "src/a.ts", "dist/b.js"]);
    let folders = ["*", "src", "{src/,dist/}"];
    assert_eq!(t.walk(&folders), set(&["README"]));
    if symlink(t.root().join("src"), t.root().join("link")) {
        let want = set(&["README", "src/a.ts", "dist/b.js", "link/a.ts"]);
        assert_eq!(t.walk(&["**"]), want);
    }
}

// WALKER_SPEC §6.1.
#[cfg(target_os = "linux")]
#[test]
fn walker_skips_a_name_that_is_not_utf8() {
    use std::ffi::OsStr;
    use std::os::unix::ffi::OsStrExt;
    let t = TmpTree::new("nonutf8", &["src/ok.txt"]);
    let bad = t.root().join(OsStr::from_bytes(b"caf\xe9"));
    if fs::create_dir(&bad).is_err() {
        return;
    }
    fs::File::create(bad.join("inner.txt")).expect("create file");
    fs::File::create(t.root().join(OsStr::from_bytes(b"caf\xe9.txt"))).expect("create file");

    for patterns in [&["**/*.txt"][..], &["*/*.txt"], &["*.txt", "*/*.txt"]] {
        assert_eq!(t.walk(patterns), set(&["src/ok.txt"]), "{patterns:?}");
    }
}

// WALKER_SPEC §6.1: `x\xff` is not read as the link `x\u{FFFD}`, the
// name a lossy decoding gives it.
#[cfg(target_os = "linux")]
#[test]
fn walker_reads_a_name_that_is_not_utf8_under_no_other_name() {
    use std::ffi::OsStr;
    use std::os::unix::ffi::OsStrExt;
    use std::os::unix::fs::symlink;
    let files = [
        "out/secret.txt",
        "src/ok.txt",
        "src/real\u{FFFD}.txt",
        "src/d\u{FFFD}/in.txt",
    ];
    let t = TmpTree::new("nonutf8_twin", &files);
    let cwd = t.root().join("src");
    let bad = cwd.join(OsStr::from_bytes(b"x\xff"));
    if fs::create_dir(&bad).is_err() {
        return;
    }
    fs::File::create(bad.join("in.txt")).expect("create file");
    fs::File::create(cwd.join(OsStr::from_bytes(b"k\xff.txt"))).expect("create file");
    symlink(t.root().join("out"), cwd.join("x\u{FFFD}")).expect("create link");
    symlink(t.root().join("out/secret.txt"), cwd.join("k\u{FFFD}.txt")).expect("create link");

    let kept = [
        "d\u{FFFD}/in.txt",
        "k\u{FFFD}.txt",
        "ok.txt",
        "real\u{FFFD}.txt",
    ];
    for follow_symlinks in [false, true] {
        let opts = WalkOptions {
            follow_symlinks,
            ..WalkOptions::new(&cwd)
        };
        let got = collect_rel(Walk::from_patterns(["**/*.txt"], opts).unwrap(), &cwd);
        let mut expected = set(&kept);
        if follow_symlinks {
            expected.insert("x\u{FFFD}/secret.txt".to_string());
        }
        assert_eq!(got, expected, "follow_symlinks: {follow_symlinks}");
    }
}

// A link to a device is skipped, a mode-000 file is returned, an ignore
// entry `.` hides nothing, a link as `cwd` is walked under its own
// spelling, a broken one is one Io error, and `/` as `cwd` joins
// without `//`.
#[cfg(unix)]
#[test]
fn walker_unix_odds() {
    use std::os::unix::fs::PermissionsExt;
    let t = TmpTree::new("unix_odds", &["d/a.txt", "locked.txt"]);
    symlink("/dev/null", t.root().join("null.txt"));
    symlink("d", t.root().join("dlink"));
    symlink("missing", t.root().join("broken"));
    let locked = t.root().join("locked.txt");
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();
    assert_eq!(t.walk(&["*.txt"]), set(&["locked.txt"]));
    assert_eq!(t.walk(&["null.txt", "locked.txt"]), set(&["locked.txt"]));
    let mut opts = WalkOptions::new(t.root());
    opts.ignore = vec![".".to_string()];
    let all = set(&["d/a.txt", "dlink/a.txt", "locked.txt"]);
    assert_eq!(t.walk_with(&["**/*.txt"], opts), all);
    for follow_symlinks in [true, false] {
        let cwd = t.root().join("dlink");
        let opts = WalkOptions {
            follow_symlinks,
            ..WalkOptions::new(&cwd)
        };
        let got: Vec<_> = Walk::new("*.txt", opts)
            .unwrap()
            .map(|r| r.unwrap().into_path())
            .collect();
        assert_eq!(got, [cwd.join("a.txt")]);
    }
    let broken = t.root().join("broken");
    let got: Vec<_> = Walk::new("*", broken.as_path()).unwrap().collect();
    assert!(
        matches!(got.as_slice(), [Err(WalkError::Io { path, .. })] if *path == broken),
        "{got:?}"
    );
    if Path::new("/etc/hosts").exists() {
        let got: Vec<_> = Walk::new("etc/hosts", "/")
            .unwrap()
            .map(|r| r.unwrap().into_path())
            .collect();
        assert_eq!(got, [PathBuf::from("/etc/hosts")]);
    }
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o644)).unwrap();
}

// A path over 260 characters, walked and seeded.
#[test]
fn walker_reaches_a_long_path() {
    let long = ["d", "e", "f"].map(|c| c.repeat(100)).join("/") + "/x.txt";
    let t = TmpTree::new("long", &[&long]);
    assert_eq!(t.walk(&["**/*.txt"]), set(&[&long]));
    assert_eq!(t.walk(&[&long]), set(&[&long]));
}

// A link back to its ancestor is walked once more, then caught.
#[test]
fn walker_follow_symlinks_on_breaks_cycles() {
    let t = TmpTree::new("follow_cycle", &["a.txt"]);
    if !symlink(t.root(), t.root().join("loop")) {
        return;
    }

    let opts = WalkOptions {
        follow_symlinks: true,
        ..WalkOptions::new(t.root())
    };
    let got = t.walk_with(&["**/*.txt"], opts);
    assert!(
        got.contains("a.txt"),
        "cycle protection must still yield the real file; got {got:?}"
    );
    assert!(
        got.iter().all(|p| !p.contains("loop/loop")),
        "cycle protection must cap depth at one re-entry; got {got:?}"
    );
}

// A cycle is found by the folder a link reaches, whatever its spelling:
// where the filesystem folds case, `../A` and `../a` are one folder.
#[test]
fn walker_finds_cycles_by_the_on_disk_spelling() {
    let probe = TmpTree::new("case_probe", &["X"]);
    if !probe.root().join("x").exists() {
        return;
    }
    let t = TmpTree::new("case_cycle", &["a/x.txt"]);
    if !symlink("../A", t.root().join("a/up1")) || !symlink("../a", t.root().join("a/up2")) {
        return;
    }
    let want = set(&["a/up1/x.txt", "a/up2/x.txt", "a/x.txt"]);
    assert_eq!(t.walk(&["**/*.txt"]), want);
}

// WALKER_SPEC §4.3: a `..` takes back the name before it, by text alone,
// as `cwd` does (§2.2), so a link before it is not followed. A name with dots
// is a name, and an escaped `\.\.` names a `..` that no listing yields.
#[test]
fn walker_reads_dot_dot_by_text() {
    let outer = TmpTree::new(
        "dotdot_read",
        &["secret/s.txt", "sandbox/ok.txt", "sandbox/d/in.txt"],
    );
    let cwd = outer.root().join("sandbox");
    let walk = |patterns: &[&str]| collect_rel(Walk::from_patterns(patterns, &cwd).unwrap(), &cwd);
    assert_eq!(walk(&["d/../*.txt"]), set(&["ok.txt"]));
    assert_eq!(walk(&["d/e/../../ok.txt"]), set(&["ok.txt"]));
    assert_eq!(walk(&["**", "!d/e/..", "!ok.txt/e/.."]), set(&["d/in.txt"]));
    assert_eq!(walk(&["**", "!d/e/../"]), set(&["ok.txt"]));
    assert_eq!(walk(&["*.txt", "d/.."]), set(&["ok.txt"]));
    assert_eq!(walk(&["**/*.txt", "!d/x/../in.txt"]), set(&["ok.txt"]));
    assert_eq!(walk(&["{d/x/../in,ok}.txt"]), set(&["d/in.txt", "ok.txt"]));
    let names = ["*.txt", "..x", "x..", ".../a", r"\.\./secret/*.txt"];
    assert_eq!(walk(&names), set(&["ok.txt"]));
    if symlink(outer.root().join("secret"), cwd.join("link")) {
        assert_eq!(walk(&["link/../*.txt"]), set(&["ok.txt"]));
    }
}

// A `..` that would go above `cwd` is refused, and so is one after a
// wildcard, since which folder it leaves depends on what the wildcard
// matched.
#[test]
fn walker_refuses_dot_dot_it_cannot_read() {
    let t = TmpTree::new("dotdot_refused", &["ok.txt"]);
    let above = "cannot go above `cwd`";
    let wild = "`..` must follow a name without wildcards";
    for (p, want) in [
        ("..", above),
        ("../x/*.txt", above),
        ("../**/*.txt", above),
        ("d/../../x", above),
        ("./../x", above),
        ("!../x", above),
        ("*/../ok.txt", wild),
        ("**/../x", wild),
        ("{d,e}/../x", wild),
        (r"d\*/../x", wild),
    ] {
        let err = Walk::from_patterns(["*.txt", p], t.root()).unwrap_err();
        let (pattern, reason, source) = invalid(&err);
        assert_eq!((pattern, reason), (p, want));
        assert!(source.is_none());
    }
    let opts = WalkOptions {
        ignore: vec!["../x".to_string()],
        ..WalkOptions::new(t.root())
    };
    assert_eq!(invalid(&Walk::new("*.txt", opts).unwrap_err()).1, above);
}

// With `follow_symlinks = false` a link is yielded as itself and not
// entered, except on a path a pattern spells out, which is read through
// whatever the other patterns are (WALKER_SPEC §5.2).
#[test]
fn walker_follow_false_yields_a_link_and_reads_a_named_one() {
    let t = TmpTree::new("nofollow", &["real/a.txt", "real/sub/b.txt"]);
    if !symlink(t.root().join("real"), t.root().join("link"))
        || !symlink(t.root().join("real/a.txt"), t.root().join("flink.txt"))
        || !symlink(t.root().join("real"), t.root().join("real/loop"))
        || !symlink(t.root().join("missing"), t.root().join("broken"))
    {
        return;
    }
    let off = |case_insensitive| WalkOptions {
        follow_symlinks: false,
        case_insensitive,
        ..WalkOptions::new(t.root())
    };
    for (patterns, want) in [
        (
            &["**/*.txt"][..],
            &["flink.txt", "real/a.txt", "real/sub/b.txt"][..],
        ),
        (&["*"], &["broken", "flink.txt", "link"]),
        (&["link/*.txt"], &["link/a.txt"]),
        (&["link/sub/*.txt"], &["link/sub/b.txt"]),
        (&["link/**/*.txt"], &["link/a.txt", "link/sub/b.txt"]),
        (&["link/*"], &["link/a.txt", "link/loop"]),
        (&["flink.txt", "broken"], &["flink.txt"]),
        (&["**/*.md", "link/*.txt"], &["link/a.txt"]),
        (&["**/*.md", "LINK/*.txt"], &[]),
    ] {
        assert_eq!(t.walk_with(patterns, off(false)), set(want), "{patterns:?}");
    }
    let folded = t.walk_with(&["**/*.md", "LINK/*.txt"], off(true));
    assert_eq!(folded, set(&["link/a.txt"]));
}

// A named path is spelled with the escapes a pattern of its own needs: `[`,
// `{` and a first `!`, but not `,`, `]` or `}`.
#[test]
fn walker_follow_false_reads_a_named_link_with_meta_bytes() {
    let t = TmpTree::new("nofollow_meta", &["real/a.txt"]);
    for name in ["!a,b]c}", "[d{e"] {
        if !symlink(t.root().join("real"), t.root().join(name)) {
            return;
        }
    }
    let opts = WalkOptions {
        follow_symlinks: false,
        ..WalkOptions::new(t.root())
    };
    let patterns = ["**/*.md", "\\!a,b]c}/*.txt", "\\[d\\{e/*.txt"];
    let want = set(&["!a,b]c}/a.txt", "[d{e/a.txt"]);
    assert_eq!(t.walk_with(&patterns, opts), want);
}

// Seeds pass the ignore rules as walked entries do: a literal file, a
// seeded folder, a seed below a folder whose files are all left out.
#[test]
fn walker_ignore_applies_to_seeded_prefixes() {
    let t = TmpTree::new("ignore_seed", &["src/generated/api.ts", "src/index.ts"]);

    let opts = |ignore: &[&str]| WalkOptions {
        ignore: ignore.iter().map(|s| s.to_string()).collect(),
        ..WalkOptions::new(t.root())
    };

    let got = t.walk_with(&["src/generated/api.ts"], opts(&["**/generated/**"]));
    assert!(got.is_empty(), "seeded file escaped ignore: {got:?}");

    let got = t.walk(&["src/generated/api.ts", "!**/generated/**"]);
    assert!(
        got.is_empty(),
        "auto-split negative escaped seeding: {got:?}"
    );

    let got = t.walk_with(&["src/generated/*.ts"], opts(&["**/generated/"]));
    assert!(got.is_empty(), "seeded dir escaped ignore: {got:?}");

    // A name alone leaves out a file of that name, not the folder (§3.2).
    let got = t.walk_with(&["src/generated/*.ts"], opts(&["**/generated"]));
    assert_eq!(got, set(&["src/generated/api.ts"]));

    let got = t.walk_with(&["src/generated/api.ts"], opts(&["src/**"]));
    assert!(
        got.is_empty(),
        "seed below a left-out folder escaped: {got:?}"
    );

    let got = t.walk_with(&["src/**/*.ts"], opts(&["**/generated/**"]));
    assert_eq!(got, set(&["src/index.ts"]));
}

// A broken link that is followed leads nowhere, in a seed as in a walk. One
// that is not followed is returned as a link.
#[test]
fn walker_skips_broken_symlink_it_follows() {
    let t = TmpTree::new("broken_seed", &["links/"]);
    if !symlink("/nonexistent-target-xyz", t.root().join("links/broken.txt")) {
        return;
    }

    assert!(t.walk(&["links/*.txt"]).is_empty());
    assert!(t.walk(&["links/broken.txt"]).is_empty());

    let unfollowed = WalkOptions {
        follow_symlinks: false,
        ..WalkOptions::new(t.root())
    };
    let entry = Walk::new("links/*.txt", unfollowed.clone())
        .unwrap()
        .next()
        .expect("one entry")
        .expect("no error");
    assert!(entry.file_type().is_symlink());
    // A path the pattern names is followed all the same.
    assert!(
        Walk::new("links/broken.txt", unfollowed)
            .unwrap()
            .next()
            .is_none()
    );
}

// An EACCES on a seed's lstat is one Io error, as a root walk yields it.
#[cfg(unix)]
#[test]
fn walker_seed_surfaces_permission_error() {
    use std::os::unix::fs::PermissionsExt;
    let t = TmpTree::new("eacces_seed", &["locked/b.txt"]);
    let locked = t.root().join("locked");
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();

    // Root reads anything.
    if fs::read_dir(&locked).is_ok() {
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
        return;
    }

    let results: Vec<_> = Walk::new("locked/b.txt", t.root()).unwrap().collect();
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
    assert!(
        matches!(results.as_slice(), [Err(WalkError::Io { .. })]),
        "seed EACCES must surface as an Io error: {results:?}"
    );
}

// A link whose target cannot be checked is an Io error where the link could
// be returned or entered, and is skipped elsewhere: a folder whose files
// `src/x.js/` all leaves out is not entered.
#[cfg(unix)]
#[test]
fn walker_reports_a_link_it_cannot_check() {
    use std::os::unix::fs::PermissionsExt;
    let t = TmpTree::new("eacces_link", &["locked/a.js", "src/b.ts"]);
    std::os::unix::fs::symlink("../locked/a.js", t.root().join("src/x.js")).unwrap();
    let locked = t.root().join("locked");
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();

    // Root reads anything.
    if fs::metadata(locked.join("a.js")).is_ok() {
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
        return;
    }

    let walk = |pattern, ignore: &[&str]| {
        let options = WalkOptions {
            cwd: t.root().into(),
            ignore: ignore.iter().map(|s| s.to_string()).collect(),
            ..WalkOptions::default()
        };
        Walk::new(pattern, options).unwrap().collect::<Vec<_>>()
    };
    let wanted = walk("src/*.js", &[]);
    let as_file = walk("src/*", &["src/x.js/"]);
    let other = walk("src/*.ts", &[]);
    let below = walk("src/**/*.ts", &["src/x.js/"]);
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
    for results in [&wanted, &as_file] {
        assert!(
            results.iter().any(
                |r| matches!(r, Err(WalkError::Io { path, .. }) if path.ends_with("src/x.js"))
            ),
            "{results:?}"
        );
    }
    for results in [&other, &below] {
        assert!(
            matches!(results.as_slice(), [Ok(entry)] if entry.relative() == "src/b.ts"),
            "{results:?}"
        );
    }
}

// A folder that can be listed but not entered gives its names, one that
// holds U+FFFD too: their types come from the listing.
#[cfg(unix)]
#[test]
fn walker_lists_a_folder_it_cannot_enter() {
    use std::os::unix::fs::PermissionsExt;
    let t = TmpTree::new("list_only", &["d/x.txt", "d/a\u{FFFD}.txt"]);
    let d = t.root().join("d");
    fs::set_permissions(&d, fs::Permissions::from_mode(0o644)).unwrap();

    // Root enters anything.
    if fs::metadata(d.join("x.txt")).is_ok() {
        fs::set_permissions(&d, fs::Permissions::from_mode(0o755)).unwrap();
        return;
    }

    let walk = |pattern| {
        Walk::new(pattern, t.root())
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
    };
    let results = [walk("d/*.txt"), walk("**/*.txt")];
    fs::set_permissions(&d, fs::Permissions::from_mode(0o755)).unwrap();
    for entries in results {
        let names: BTreeSet<_> = entries
            .expect("no walker error")
            .iter()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, set(&["a\u{FFFD}.txt", "x.txt"]));
    }
}

// A folder whose read fails mid-walk is one Io error, yielded in place,
// and the walk goes on to the folders after it (WALKER_SPEC §9.3).
#[cfg(unix)]
#[test]
fn walker_yields_a_failed_folder_read_and_goes_on() {
    use std::os::unix::fs::PermissionsExt;
    let t = TmpTree::new("eacces_mid", &["a/1.txt", "m/locked/x.txt", "z/2.txt"]);
    let locked = t.root().join("m/locked");
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();

    // Root reads anything.
    if fs::read_dir(&locked).is_ok() {
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
        return;
    }

    let results: Vec<_> = Walk::new("**/*.txt", t.root()).unwrap().collect();
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
    let (files, errors): (Vec<_>, Vec<_>) = results.into_iter().partition(Result::is_ok);
    let files: BTreeSet<_> = files
        .into_iter()
        .map(|r| r.unwrap().relative().into_owned())
        .collect();
    assert_eq!(files, set(&["a/1.txt", "z/2.txt"]));
    assert!(
        matches!(errors.as_slice(), [Err(WalkError::Io { path, source })]
            if *path == locked && source.kind() == std::io::ErrorKind::PermissionDenied),
        "one Io error for the locked folder: {errors:?}"
    );
}

// WALKER_SPEC §9.4 by the mode of `d`: `--x` opens names but lists
// none, a mode without `x` lists names but opens none, `000` as `cwd`
// gives nothing. The walk yields what it can and one Io error per failure.
#[cfg(unix)]
#[test]
fn walker_folder_modes() {
    use std::os::unix::fs::PermissionsExt;
    let t = TmpTree::new("modes", &["d/x.txt", "d/sub/y.txt"]);
    let d = t.root().join("d");
    let lock = |mode| fs::set_permissions(&d, fs::Permissions::from_mode(mode)).unwrap();
    lock(0o000);
    let root_reads = fs::read_dir(&d).is_ok();
    lock(0o755);
    if root_reads {
        return;
    }
    // Mode, cwd, pattern, the files, the folder that fails.
    let rows = [
        (0o111, "", "**/*.txt", "", "d"),
        (0o111, "", "d/x.txt", "d/x.txt", ""),
        (0o111, "", "d/sub/y.txt", "d/sub/y.txt", ""),
        (0o644, "", "d/*.txt", "d/x.txt", ""),
        (0o644, "", "d/x.txt", "", "d/x.txt"),
        (0o644, "", "**/*.txt", "d/x.txt", "d/sub"),
        (0o000, "d", "**/*.txt", "", "d"),
        (0o000, "d", "x.txt", "", "d/x.txt"),
    ];
    for (mode, cwd, pattern, files, error) in rows {
        lock(mode);
        let results: Vec<_> = Walk::new(pattern, t.root().join(cwd)).unwrap().collect();
        lock(0o755);
        let (mut got_files, mut got_errors) = (BTreeSet::new(), vec![]);
        for r in results {
            match r {
                Ok(e) => got_files.insert(e.into_path()),
                Err(WalkError::Io { path, source }) => {
                    assert_eq!(source.kind(), std::io::ErrorKind::PermissionDenied);
                    got_errors.push(path);
                    true
                }
                Err(e) => panic!("{e}"),
            };
        }
        let row = format!("{mode:o} {cwd:?} {pattern}");
        let paths =
            |rels: &str| -> Vec<_> { rels.split_whitespace().map(|r| t.root().join(r)).collect() };
        assert_eq!(got_files, paths(files).into_iter().collect(), "{row}");
        assert_eq!(got_errors, paths(error), "{row}");
    }
}

// Seeds come in byte order, so the ones under a folder follow each other
// and its EACCES is one Io error, even when another folder's seed is
// shorter than the last of them.
#[cfg(unix)]
#[test]
fn walker_seed_reports_a_shared_folder_once() {
    use std::os::unix::fs::PermissionsExt;
    let files = [
        "locked/sub/a.txt",
        "locked/xx/ccc.txt",
        "locked/sub/bbbb.txt",
    ];
    let t = TmpTree::new("eacces_head", &files);
    let locked = t.root().join("locked");
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();

    // Root reads anything.
    if fs::read_dir(&locked).is_ok() {
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
        return;
    }

    let results: Vec<_> = Walk::from_patterns(files, t.root()).unwrap().collect();
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
    let failed: Vec<_> = results
        .iter()
        .map(|r| match r {
            Err(WalkError::Io { path, .. }) => path.strip_prefix(t.root()).unwrap(),
            other => panic!("only errors expected: {other:?}"),
        })
        .collect();
    assert_eq!(failed, [Path::new("locked/sub"), Path::new("locked/xx")]);
}

// WALKER_SPEC §4.3: same path, same depth; a bare `.` matches nothing.
#[test]
fn walker_normalizes_dot_and_doubleslash_patterns() {
    let t = TmpTree::new("normalize", &["a/b/x.txt"]);

    for pat in ["./a/b/*.txt", "a//b/*.txt", "a/./b/*.txt", ".//a/b/*.txt"] {
        let got = t.walk(&[pat]);
        assert_eq!(
            got,
            set(&["a/b/x.txt"]),
            "{pat:?} must emit the clean spelling"
        );
    }

    let entry = Walk::new("./a/b/*.txt", t.root())
        .unwrap()
        .next()
        .expect("one entry")
        .expect("no error");
    assert_eq!(entry.depth(), 3, "normalized prefix must not inflate depth");

    let got = t.walk(&["."]);
    assert!(got.is_empty(), "`.` must not emit `cwd` itself: {got:?}");
}

// WALKER_SPEC §7.
#[test]
fn walker_seed_order_is_forward() {
    let t = TmpTree::new("seed_order", &["sa/1.txt", "sbb/2.txt", "sc/3.txt"]);

    let got: Vec<String> = Walk::new("{sc,sa,sbb}/*.txt", t.root())
        .unwrap()
        .map(|r| r.unwrap().relative().into_owned())
        .collect();
    assert_eq!(
        got,
        vec!["sa/1.txt", "sbb/2.txt", "sc/3.txt"],
        "seeds must drain in prefix order, byte order"
    );
}

#[test]
fn walker_seed_skips_looping_symlink_like_walk() {
    let t = TmpTree::new("loop_seed", &["links/"]);
    if !symlink("loop.txt", t.root().join("links/loop.txt")) {
        return;
    }

    assert!(t.walk(&["links/*.txt"]).is_empty());
    assert!(t.walk(&["links/loop.txt"]).is_empty());
}

// A missing `cwd`, or a file as `cwd`, is one Io error that names it,
// whatever the pattern's shape.
#[test]
fn walker_bad_cwd_fails_for_every_pattern_shape() {
    let t = TmpTree::new("bad_cwd", &["file.txt"]);
    let (missing, file) = (t.root().join("missing"), t.root().join("file.txt"));
    for cwd in [missing.as_path(), file.as_path()] {
        for pattern in ["src/*.rs", "Cargo.toml", "**/*.rs"] {
            let results: Vec<_> = Walk::new(pattern, cwd).unwrap().collect();
            assert!(
                matches!(results.as_slice(), [Err(WalkError::Io { path, .. })] if path == cwd),
                "{pattern} under {}: {results:?}",
                cwd.display()
            );
        }
    }
}

// `{a,/b}/x` gives the prefix `/b/x`, and `{a/..,b}/x` the prefix
// `a/../x`, which no walked path holds.
#[test]
fn walker_seed_with_an_empty_or_dot_segment_is_dropped() {
    let t = TmpTree::new("empty_seg", &["x", "a/x", "a/y", "a/b/x", "b/x"]);
    assert_eq!(t.walk(&["{a,/b}/x"]), set(&["a/x"]));
    assert_eq!(t.walk(&["{/a,/b}/x"]), set(&[]));
    // A written `//` is collapsed first (WALKER_SPEC §4.3).
    assert_eq!(t.walk(&["{a//b,b}/x"]), set(&["a/b/x", "b/x"]));
    assert_eq!(t.walk(&["{a/..,b}/x"]), set(&["b/x"]));
    assert_eq!(t.walk(&["{a/.,b}/y"]), set(&[]));
    assert_eq!(t.walk(&["a/{b,}/y"]), set(&[]));
}

// A looping link, a name too long, a name with a NUL: a root walk lists
// nothing there, so a seed there is silent too.
#[test]
fn walker_seed_errors_follow_the_root_walk() {
    let t = TmpTree::new("seed_errors", &["ok.txt"]);
    if !symlink("loop", t.root().join("loop")) {
        return;
    }
    assert_eq!(t.walk(&["{ok.txt,loop/x.txt}"]), set(&["ok.txt"]));
    assert_eq!(t.walk(&[&("a".repeat(300) + "/*.txt")]), set(&[]));
    assert_eq!(t.walk(&["{ok.txt,a\0b/x.txt}"]), set(&["ok.txt"]));
}

// A path too long to stat as a whole: the seed reports the entry its
// folder lists, and drops the one it does not (WALKER_SPEC §9.4).
#[cfg(unix)]
#[test]
fn walker_seed_reports_a_path_too_long_to_stat() {
    let limit = if cfg!(target_os = "macos") {
        1024
    } else {
        4096
    };
    let t = TmpTree::new("long_path", &[]);
    let mut folder = String::new();
    while t.root().as_os_str().len() + folder.len() + 51 < limit - 60 {
        folder.push_str(&"d".repeat(50));
        folder.push('/');
    }
    t.touch(&folder);
    let name = "f".repeat(200) + ".txt";
    let made = std::process::Command::new("touch")
        .arg(&name)
        .current_dir(t.root().join(&folder))
        .status()
        .unwrap();
    assert!(made.success());
    let file = format!("{folder}{name}");
    assert!(fs::symlink_metadata(t.root().join(&file)).is_err());

    let results: Vec<_> = Walk::new(file.as_str(), t.root()).unwrap().collect();
    assert!(
        matches!(results.as_slice(), [Err(WalkError::Io { .. })]),
        "a path too long must surface as an Io error: {results:?}"
    );
    assert_eq!(t.walk(&[&format!("{folder}*.txt")]), set(&[&file]));
    let missing = format!("{folder}{}.txt", "g".repeat(200));
    assert_eq!(t.walk(&[&missing]), set(&[]));
}

// A seed through a link starts with the link on its way down, as a root
// walk does.
#[test]
fn walker_seed_through_a_symlink_knows_its_cycle() {
    let t = TmpTree::new("seed_cycle", &["a/x.txt"]);
    if !symlink(".", t.root().join("a/link")) {
        return;
    }
    let walk = |p: &str| t.walk(&[p]);
    for (seeded, root) in [
        ("a/link/**/*.txt", "*/link/**/*.txt"),
        ("a/link/link/**/*.txt", "*/link/link/**/*.txt"),
        ("a/link/link/x.txt", "*/link/link/x.txt"),
    ] {
        assert_eq!(walk(seeded), walk(root), "{seeded}");
    }
    assert_eq!(walk("a/link/**/*.txt"), set(&["a/link/x.txt"]));
}

// `d/.` is `d` (WALKER_SPEC §4.3): a last `.` is removed like any other,
// and only a written `/` stands for the files below a folder.
#[test]
fn walker_drops_a_trailing_dot() {
    let t = TmpTree::new("trailing_dot", &["x.txt", "d/y.txt", "d/e/z.txt"]);
    assert_eq!(t.walk(&["*/."]), set(&["x.txt"]));
    assert_eq!(t.walk(&["**/."]), set(&["x.txt", "d/y.txt", "d/e/z.txt"]));
    let ignoring = |entry: &str| {
        let opts = WalkOptions {
            ignore: vec![entry.to_string()],
            ..WalkOptions::new(t.root())
        };
        t.walk_with(&["**"], opts)
    };
    assert_eq!(ignoring("*/."), set(&["d/y.txt", "d/e/z.txt"]));
    assert_eq!(ignoring("d/e/."), set(&["x.txt", "d/y.txt", "d/e/z.txt"]));
    assert_eq!(ignoring("d/./"), set(&["x.txt"]));
}

// As Node's `path.resolve`: `jump/..` is the folder holding `jump`, not
// the parent of the link's target.
#[test]
fn walker_cwd_resolves_dot_dot_as_text() {
    let t = TmpTree::new(
        "cwd_dotdot",
        &["top.txt", "real/inner/in.txt", "real/r.txt"],
    );
    if !symlink("real/inner", t.root().join("jump")) {
        return;
    }
    let cwd = t.root().join("jump/..");
    let got: Vec<PathBuf> = Walk::new("*.txt", cwd.as_path())
        .unwrap()
        .map(|r| r.unwrap().into_path())
        .collect();
    assert_eq!(got, [t.root().join("top.txt")]);
    let roundabout = t.root().join("nonexistent/../real");
    let got = collect_rel(
        Walk::new("*.txt", roundabout.as_path()).unwrap(),
        &t.root().join("real"),
    );
    assert_eq!(got, set(&["r.txt"]));
}

// A junction is a link to the walker: followed or not with the option,
// and a cycle through it caught as a symlink's is, by a seed too.
#[cfg(windows)]
#[test]
fn walker_takes_a_junction_for_a_link() {
    let t = TmpTree::new("junction", &["a/x.txt"]);
    let made = std::process::Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(t.root().join("a\\up"))
        .arg(t.root())
        .output()
        .expect("run mklink");
    assert!(made.status.success(), "{made:?}");
    let follow = |on| WalkOptions {
        follow_symlinks: on,
        ..WalkOptions::new(t.root())
    };
    let both = set(&["a/up/a/x.txt", "a/x.txt"]);
    assert_eq!(t.walk_with(&["**/*.txt"], follow(true)), both);
    assert_eq!(t.walk_with(&["**/*.txt"], follow(false)), set(&["a/x.txt"]));
    let seeds = ["a/up/a/up/a/x.txt", "a/up/a/x.txt"];
    assert_eq!(t.walk_with(&seeds, follow(true)), set(&["a/up/a/x.txt"]));
}

// With the current folder gone, a relative `cwd` cannot be made absolute:
// construction fails with one Io error that names `cwd` as given.
#[cfg(unix)]
#[test]
fn walker_relative_cwd_without_a_current_folder_is_an_io_error() {
    let _guard = CWD_LOCK.lock().expect("cwd lock poisoned");
    let t = TmpTree::new("cwd_gone", &[]);
    let orig = std::env::current_dir().expect("save cwd");
    std::env::set_current_dir(t.root()).expect("chdir into tmp");
    fs::remove_dir(t.root()).expect("remove the current folder");
    let results = [".", ""].map(|cwd| Walk::new("*", cwd).map(|_| ()));
    std::env::set_current_dir(&orig).expect("restore cwd");
    for (cwd, result) in [".", ""].into_iter().zip(results) {
        assert!(
            matches!(&result, Err(WalkError::Io { path, .. }) if path.as_os_str() == cwd),
            "{cwd:?}: {result:?}"
        );
    }
}

#[test]
fn walker_empty_cwd_is_the_current_folder() {
    let _guard = CWD_LOCK.lock().expect("cwd lock poisoned");
    let t = TmpTree::new("empty_cwd", &["here.txt"]);
    let orig = std::env::current_dir().expect("save cwd");
    std::env::set_current_dir(t.root()).expect("chdir into tmp");
    let here = std::env::current_dir().expect("cwd");
    let walker = Walk::new("*.txt", "").unwrap();
    std::env::set_current_dir(&orig).expect("restore cwd");
    assert_eq!(walker.cwd(), here);
    let got: Vec<_> = walker.map(|r| r.unwrap().into_path()).collect();
    assert_eq!(got, [here.join("here.txt")]);
}

#[test]
fn walker_error_names_the_pattern_as_written() {
    let err = Walk::from_patterns(["src/**", "!src/[z-a]"], ".").unwrap_err();
    let (pattern, reason, _) = invalid(&err);
    assert_eq!(pattern, "!src/[z-a]");
    assert!(
        reason.contains("byte 5") && reason.contains("'src/[z-a]'"),
        "{reason}"
    );
    let err = Walk::new("src/[z-a]", ".").unwrap_err();
    assert!(!err.to_string().contains("read as"), "{err}");
}

// Seeds are laid out on the first `next()`, as folders are read.
#[test]
fn walker_seeds_see_the_tree_when_iterated() {
    let t = TmpTree::new("lazy_seed", &["a.txt"]);
    let literal = Walk::new("a.txt", t.root()).unwrap();
    let glob = Walk::new("*.txt", t.root()).unwrap();
    fs::remove_file(t.root().join("a.txt")).unwrap();
    assert_eq!(collect_rel(literal, t.root()), set(&[]));
    assert_eq!(collect_rel(glob, t.root()), set(&[]));
}

// `**/node_modules/**/*` takes every path below `node_modules`, so the
// folder is never read.
#[cfg(unix)]
#[test]
fn walker_skips_a_subtree_the_ignore_covers() {
    use std::os::unix::fs::PermissionsExt;
    let t = TmpTree::new("ignore_prune", &["src/a.js", "node_modules/p/f.js"]);
    let locked = t.root().join("node_modules");
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();
    let readable = fs::read_dir(&locked).is_ok();
    let opts = WalkOptions {
        cwd: t.root().to_path_buf(),
        ignore: vec!["**/node_modules/**/*".to_string()],
        ..WalkOptions::default()
    };
    let pruned: Vec<_> = Walk::new("**/*.js", opts).unwrap().collect();
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
    if readable {
        return;
    }
    let paths: Vec<_> = pruned.into_iter().map(|r| r.unwrap().into_path()).collect();
    assert_eq!(paths, [t.root().join("src/a.js")]);
}

// WALKER_SPEC §4.2: only the leading `!`s count; the rest is normalized.
#[test]
fn walker_counts_only_the_leading_bangs() {
    let t = TmpTree::new("bang_lead", &["x", "y", "d/z"]);
    assert_eq!(t.walk(&["**", "!./x"]), set(&["y", "d/z"]));
    assert_eq!(t.walk(&["**", "!./d/**"]), set(&["x", "y"]));
    assert_eq!(t.walk(&["!!x"]), set(&["x"]));
    assert_eq!(t.walk(&["x", "!.", "!!./."]), set(&["x"]));
    assert!(t.walk(&["**", "!./"]).is_empty());
}

// WALKER_SPEC §4.2: only the leading `!`s count, so a `!` that a removed
// `./` brings to the front is part of the name, in an `ignore` entry too.
#[test]
fn walker_reads_a_later_bang_as_part_of_the_name() {
    let t = TmpTree::new("bang_late", &["x", "!x", "!/a.js"]);
    assert_eq!(t.walk(&["./!x"]), set(&["!x"]));
    assert_eq!(t.walk(&["./!/a.js", "d/../!x"]), set(&["!/a.js", "!x"]));
    assert_eq!(t.walk(&["*", "!./!x"]), set(&["x"]));
    let opts = WalkOptions {
        ignore: vec!["./!x".to_string()],
        ..WalkOptions::new(t.root())
    };
    assert_eq!(
        collect_rel(Walk::new("*", opts).unwrap(), t.root()),
        set(&["x"])
    );
}

// Counted in bytes as written, before the `!` split and normalizing, so a
// `./` run cannot hide the length, and again as read, where a trailing `/`
// is `/**`. The message quotes a head only.
#[test]
fn walker_refuses_a_pattern_too_long_as_written_or_read() {
    use globstar::error::MAX_PATTERN_LEN;
    let t = TmpTree::new("too_long", &["x"]);
    let huge = format!("/[{}", "a".repeat(1 << 20));
    let padded = "./".repeat(MAX_PATTERN_LEN / 2) + "x";
    let wide = "é".repeat(MAX_PATTERN_LEN / 2) + "x";
    let slash = "a".repeat(MAX_PATTERN_LEN - 1) + "/";
    let cases = [
        (&huge, false, huge.len()),
        (&padded, false, padded.len()),
        (&wide, false, wide.len()),
        (&huge, true, huge.len()),
        (&slash, false, MAX_PATTERN_LEN + 2),
        (&slash, true, MAX_PATTERN_LEN + 2),
    ];
    for (written, in_ignore, len) in cases {
        let mut patterns = vec!["**"];
        let mut opts = WalkOptions::new(t.root());
        if in_ignore {
            opts.ignore.push(written.clone());
        } else {
            patterns.push(written);
        }
        let start = std::time::Instant::now();
        let err = Walk::from_patterns(patterns, opts).unwrap_err();
        assert!(start.elapsed().as_millis() < 500, "{:?}", start.elapsed());
        let (pattern, reason, source) = invalid(&err);
        let head: String = written.chars().take(64).collect();
        assert_eq!(pattern, head + "…");
        assert_eq!(reason, format!("pattern too long: {len} > 65536"));
        assert!(matches!(source, Some(globstar::GlobError::TooLong { .. })));
        assert!(err.to_string().len() < 200, "{err}");
    }
    let fits = "./".repeat(MAX_PATTERN_LEN / 2 - 1) + "x";
    let wide_fits = "é".repeat(MAX_PATTERN_LEN / 2);
    let slash_fits = "a".repeat(MAX_PATTERN_LEN - 3) + "/";
    assert_eq!(t.walk(&[&fits, &wide_fits, &slash_fits]), set(&["x"]));
    // A named path escapes only what its own pattern needs: a `,` takes no
    // escape, so a path of 40,000 of them still fits.
    let commas = ",".repeat(40_000) + "/*";
    let opts = WalkOptions {
        follow_symlinks: false,
        ..WalkOptions::new(t.root())
    };
    let got: Vec<_> = Walk::from_patterns([&fits, &wide_fits, &commas], opts)
        .unwrap()
        .map(|r| r.unwrap().relative().into_owned())
        .collect();
    assert_eq!(got, ["x"]);
}

#[test]
fn walker_refuses_an_ignore_entry_that_starts_with_bang() {
    for ignore in [vec!["!src/**"], vec!["!src/**", "node_modules"]] {
        let opts = WalkOptions {
            ignore: ignore.iter().map(|s| s.to_string()).collect(),
            ..WalkOptions::default()
        };
        let err = Walk::new("**", opts).unwrap_err();
        let (pattern, _, source) = invalid(&err);
        assert_eq!(pattern, "!src/**");
        assert!(source.is_none());
        assert!(err.to_string().contains("cannot start with `!`"), "{err}");
    }
}

#[test]
fn walker_takes_any_path_like_cwd() {
    let t = TmpTree::new("path_like", &["a.txt"]);
    let s = t.root().to_string_lossy().into_owned();
    let os = t.root().as_os_str();
    for walk in [
        Walk::new("*.txt", &s).unwrap(),
        Walk::new("*.txt", os).unwrap(),
        Walk::new("*.txt", os.to_os_string()).unwrap(),
    ] {
        assert_eq!(collect_rel(walk, t.root()).len(), 1);
    }
}

#[test]
fn walker_pattern_error_keeps_its_glob_error() {
    use std::error::Error;
    let err = Walk::new("[z-a]", ".").unwrap_err();
    assert_eq!(invalid(&err).0, "[z-a]");
    let source = err.source().expect("a source");
    assert!(matches!(
        source.downcast_ref::<globstar::GlobError>(),
        Some(globstar::GlobError::InvalidRange { .. })
    ));
}

// WALKER_SPEC §7: a seed reaches only what a root walk lists, under the
// spelling it lists it.
#[cfg(windows)]
#[test]
fn windows_seeds_reach_what_a_root_walk_lists() {
    let t = TmpTree::new(
        "win-seeds",
        &["src/a.ts", "src/sub/b.ts", "secret-keys/key.pem"],
    );
    let cwd = t.root();
    let walk = |patterns: &[&str], ignore: &[&str]| -> Vec<String> {
        let mut opts = WalkOptions::new(cwd);
        opts.ignore = ignore.iter().map(|s| s.to_string()).collect();
        let mut out: Vec<String> = Walk::from_patterns(patterns.iter().copied(), opts)
            .unwrap()
            .map(|r| {
                r.expect("no walker error")
                    .into_path()
                    .display()
                    .to_string()
            })
            .collect();
        out.sort();
        out
    };
    // One spelling per file, native `\`; an escaped `\` is no separator.
    let b = cwd
        .join("src")
        .join("sub")
        .join("b.ts")
        .display()
        .to_string();
    for patterns in [
        &["**/b.ts"][..],
        &["src/sub/*.ts"],
        &["src/sub/b.ts"],
        &["src\\\\sub/*.ts", "src/sub/*.ts"],
    ] {
        assert_eq!(
            walk(patterns, &[]),
            std::slice::from_ref(&b),
            "{patterns:?}"
        );
    }
    // A drive is never below `cwd`; a name Win32 rewrites reaches no
    // folder a root walk lists, nor does a stream.
    fs::write(cwd.join("src/a.ts:s"), "").unwrap();
    let drive = format!("{}/src/*.ts", cwd.display().to_string().replace('\\', "/"));
    for patterns in [
        &[drive.as_str()][..],
        &["src./*.ts"],
        &["src /*.ts"],
        &["src/a.ts."],
        &["nul"],
        &["con.txt"],
        &["secret-keys./*.pem"],
        &["src/a.ts:s"],
        &["src/nul/a.ts"],
    ] {
        assert!(walk(patterns, &["secret-keys/"]).is_empty(), "{patterns:?}");
    }
}

// A drive root, a verbatim and a UNC `cwd` each join to paths Win32 opens,
// spelled as `cwd` is.
#[cfg(windows)]
#[test]
fn windows_drive_root_verbatim_and_unc_cwds() {
    let t = TmpTree::new("win-join", &["src/a.ts"]);
    let verbatim = fs::canonicalize(t.root()).unwrap();
    let plain = PathBuf::from(&verbatim.to_str().unwrap()[4..]);
    let drive = plain.ancestors().last().unwrap();
    let below = plain.strip_prefix(drive).unwrap().to_str().unwrap();
    let unc = format!(r"\\localhost\{}$\{below}", &drive.to_str().unwrap()[..1]);
    let one = |pattern: &str, cwd: &Path| {
        let got: Vec<_> = Walk::new(pattern, cwd)
            .unwrap()
            .map(|r| r.unwrap().into_path())
            .collect();
        assert_eq!(got.len(), 1, "{pattern} in {cwd:?}: {got:?}");
        fs::metadata(&got[0]).unwrap();
        got[0].to_str().unwrap().to_string()
    };
    let got = one(&format!("{}/src/*.ts", below.replace('\\', "/")), drive);
    assert!(!got.contains('/'), "{got}");
    for pattern in ["src/*.ts", "**/*.ts"] {
        let got = one(pattern, &verbatim);
        assert!(got.starts_with(r"\\?\") && !got.contains('/'), "{got}");
        if Path::new(&unc).exists() {
            assert!(one(pattern, Path::new(&unc)).starts_with(r"\\localhost\"));
        }
    }
}

// A name with a lone surrogate is not UTF-8, so it is skipped.
#[cfg(windows)]
#[test]
fn windows_a_lone_surrogate_name_is_skipped() {
    use std::os::windows::ffi::OsStringExt;
    let t = TmpTree::new("win-surrogate", &["ok.txt"]);
    let name = std::ffi::OsString::from_wide(&[0x6B, 0xD800, 0x2E, 0x74, 0x78, 0x74]);
    fs::write(t.root().join(&name), "").unwrap();
    assert_eq!(t.walk(&["*.txt"]), set(&["ok.txt"]));
    assert_eq!(t.walk(&["**"]), set(&["ok.txt"]));
}

// A folder whose ACL denies listing is the `--x` row of
// `walker_folder_modes`: one Io error, while a name in it still opens.
#[cfg(windows)]
#[test]
fn windows_a_folder_denied_listing() {
    let t = TmpTree::new("deny", &["d/x.txt"]);
    let d = t.root().join("d");
    let icacls = |args: &[&str]| {
        let out = std::process::Command::new("icacls")
            .arg(&d)
            .args(args)
            .output()
            .expect("run icacls");
        assert!(out.status.success(), "{out:?}");
    };
    icacls(&["/deny", "*S-1-1-0:(RD)"]);
    let denied = fs::read_dir(&d).is_err();
    let walk = |pattern| Walk::new(pattern, t.root()).unwrap().collect::<Vec<_>>();
    let (all, seed) = (walk("**/*.txt"), walk("d/x.txt"));
    icacls(&["/remove:d", "*S-1-1-0"]);
    if !denied {
        return;
    }
    assert!(
        matches!(all.as_slice(), [Err(WalkError::Io { path, .. })] if *path == d),
        "{all:?}"
    );
    assert!(
        matches!(seed.as_slice(), [Ok(e)] if e.path() == d.join("x.txt")),
        "{seed:?}"
    );
}

// An 8.3 short name opens its folder, but a root walk lists the long name
// only, so a seed through the short one finds nothing, ignored or not. A
// disk that makes no short names has nothing to test.
#[cfg(windows)]
#[test]
fn windows_a_short_name_reaches_nothing() {
    let t = TmpTree::new("win-short", &["secret-keys/key.pem"]);
    if !t.root().join("SECRET~1").exists() {
        return;
    }
    for ignore in [&["secret-keys/"][..], &[]] {
        let mut opts = WalkOptions::new(t.root());
        opts.ignore = ignore.iter().map(|s| s.to_string()).collect();
        assert_eq!(
            t.walk_with(&["SECRET~1/*.pem"], opts),
            set(&[]),
            "{ignore:?}"
        );
    }
}

// WALKER_SPEC §7.3: a literal head is reached by its spelling, as the
// filesystem resolves it; the option reaches the matcher only.
#[test]
fn walker_case_rules() {
    let t = TmpTree::new(
        "case",
        &["SRC/a.rs", ".git/config", "café/b.txt", "backup~1/c.txt"],
    );
    let folds = t.root().join("src").exists();
    let walk = |pattern: &str, case_insensitive: bool, ignore: &[&str]| {
        let opts = WalkOptions {
            dot: true,
            case_insensitive,
            ignore: ignore.iter().map(|s| s.to_string()).collect(),
            ..WalkOptions::new(t.root())
        };
        t.walk_with(&[pattern], opts)
    };
    let on = |yes: bool, paths: &[&str]| if yes { set(paths) } else { set(&[]) };
    let git = &["**/.git/**"];
    assert_eq!(walk("src/*.rs", true, &[]), on(folds, &["src/a.rs"]));
    assert_eq!(walk("src/*.rs", false, &[]), on(folds, &["src/a.rs"]));
    let mut both = set(&["SRC/a.rs"]);
    both.extend(on(folds, &["src/a.rs"]));
    assert_eq!(walk("{src,SRC}/*.rs", false, &[]), both);
    assert_eq!(walk("[s]rc/*.rs", true, &[]), set(&["SRC/a.rs"]));
    assert_eq!(walk(".GIT/config", false, git), on(folds, &[".GIT/config"]));
    assert_eq!(walk(".GIT/config", true, git), set(&[]));
    assert_eq!(walk("CAFé/*", true, &[]), set(&[]));
    let short = on(folds && !cfg!(windows), &["Backup~1/c.txt"]);
    assert_eq!(walk("Backup~1/*", true, &[]), short);
}

// APFS opens an NFC spelling of a name stored NFD; a root walk never
// matches such a spelling.
#[test]
fn a_seed_finds_a_name_only_as_listed() {
    let t = TmpTree::new("nfd", &[]);
    let nfd = "e\u{301}";
    // A file system that does not keep the name as given has nothing to
    // test.
    let kept = std::panic::catch_unwind(|| {
        t.touch(&format!("{nfd}.txt"));
        t.touch(&format!("{nfd}/a.ts"));
    })
    .is_ok()
        && fs::read_dir(t.root())
            .unwrap()
            .flatten()
            .any(|e| e.file_name() == format!("{nfd}.txt").as_str());
    if !kept {
        return;
    }
    assert!(t.walk(&["\u{e9}.txt"]).is_empty());
    assert!(t.walk(&["\u{e9}/*.ts"]).is_empty());
    assert_eq!(t.walk(&[&format!("{nfd}.txt")]).len(), 1);
    assert_eq!(t.walk(&[&format!("{nfd}/*.ts")]).len(), 1);
}

#[test]
fn a_folder_gone_before_its_read_is_left_out() {
    let t = TmpTree::new("gone", &["a/1.txt", "b/2.txt", "b/c/3.txt", "d/4.txt"]);
    let mut walk = Walk::new("**/*.txt", t.root()).unwrap();
    // `cwd` holds folders only: the first entry comes from the first
    // folder read, and the other two are listed but not read.
    let first = walk.next().unwrap().unwrap().relative().into_owned();
    let top = first.split('/').next().unwrap();
    let others: Vec<_> = ["a", "b", "d"].into_iter().filter(|&d| top != d).collect();
    fs::remove_dir_all(t.root().join(others[0])).unwrap();
    fs::remove_dir_all(t.root().join(others[1])).unwrap();
    fs::write(t.root().join(others[1]), "now a file").unwrap();
    for entry in walk {
        let path = entry.unwrap().into_path();
        assert!(path.starts_with(t.root().join(top)), "{path:?}");
    }
}

// GLOB_SPEC §6.1, named as written.
#[test]
fn a_lone_bang_is_an_empty_pattern() {
    let t = TmpTree::new("lone-bang", &["a.js"]);
    for lone in ["!", "!!"] {
        let err = Walk::from_patterns(["**", lone], t.root()).unwrap_err();
        let (pattern, _, source) = invalid(&err);
        assert_eq!(pattern, lone);
        assert!(
            matches!(source, Some(globstar::GlobError::Empty)),
            "{source:?}"
        );
    }
}

// A link takes its target's type, and a dangling one leads nowhere.
#[cfg(unix)]
#[test]
fn fifos_and_sockets_are_no_files() {
    use std::os::unix::fs::symlink;
    let t = TmpTree::new("sp", &["a.txt"]);
    let root = t.root();
    let made = std::process::Command::new("mkfifo")
        .arg(root.join("fifo"))
        .status()
        .unwrap();
    assert!(made.success());
    let _sock = std::os::unix::net::UnixListener::bind(root.join("sock")).unwrap();
    symlink("fifo", root.join("to-fifo")).unwrap();
    symlink("a.txt", root.join("to-a")).unwrap();
    symlink("missing", root.join("dangling")).unwrap();
    assert_eq!(t.walk(&["*"]), set(&["a.txt", "to-a"]));
    let to_a = Walk::new("to-a", root).unwrap().next().unwrap().unwrap();
    assert!(to_a.file_type().is_file());
    for seeded in ["fifo", "sock", "to-fifo"] {
        assert!(t.walk(&[seeded]).is_empty(), "{seeded}");
    }
}

// WALKER_SPEC §3.2: an ignore pattern leaves out the files it matches. A
// folder whose name it matches is still read: only `/**` or a last `/`
// leaves out what is inside.
#[test]
fn an_ignore_pattern_leaves_out_files_only() {
    let all = [
        "dist/out.js",
        "dist/sub/x.js",
        "lib/dist",
        "src/test-utils.ts",
        "src/tests/a.ts",
        "src/tests/test-x.ts",
        "pkg/a.ts/inner.js",
        "a.ts",
    ];
    let t = TmpTree::new("ignore_files", &all);
    let ignoring = |entry: &str, patterns: &[&str]| {
        let opts = WalkOptions {
            ignore: vec![entry.to_string()],
            ..WalkOptions::new(t.root())
        };
        t.walk_with(patterns, opts)
    };
    let cases: [(&str, &[&str]); 6] = [
        ("**/dist", &["lib/dist"]),
        ("dist/*", &["dist/out.js"]),
        ("dist/**", &["dist/out.js", "dist/sub/x.js"]),
        ("dist/", &["dist/out.js", "dist/sub/x.js"]),
        ("**/test*", &["src/test-utils.ts", "src/tests/test-x.ts"]),
        ("**/a.ts", &["a.ts", "src/tests/a.ts"]),
    ];
    for (entry, gone) in cases {
        let kept: Vec<&str> = all.into_iter().filter(|p| !gone.contains(p)).collect();
        assert_eq!(ignoring(entry, &["**"]), set(&kept), "ignore {entry}");
    }
    assert_eq!(ignoring("dist", &["dist/out.js"]), set(&["dist/out.js"]));
    // A link that is not read through is a file to `ignore`.
    if symlink(t.root().join("dist"), t.root().join("ln")) {
        let walk = |entry: &str| {
            let opts = WalkOptions {
                follow_symlinks: false,
                ignore: vec![entry.to_string()],
                ..WalkOptions::new(t.root())
            };
            t.walk_with(&["*"], opts)
        };
        assert_eq!(walk("ln/**"), set(&["a.ts", "ln"]));
        assert_eq!(walk("ln"), set(&["a.ts"]));
    }
}

// WALKER_SPEC §4.3: a pattern that ends in `/` stands for every file below
// the folder, in the positive set and the ignore set alike.
#[test]
fn a_pattern_that_ends_in_a_slash_stands_for_the_files_below() {
    let t = TmpTree::new(
        "folders",
        &[
            "node_modules/p/i.js",
            "src/a.js",
            "src/node_modules/q.js",
            "build",
            "dist/x.js",
        ],
    );
    let walk = |patterns: &[&str], ignore: &[&str]| {
        let mut opts = WalkOptions::new(t.root());
        opts.ignore = ignore.iter().map(|s| s.to_string()).collect();
        t.walk_with(patterns, opts)
    };
    let cases: [(&[&str], &[&str], &[&str]); 9] = [
        (
            &["**/*.js"],
            &["node_modules/"],
            &["dist/x.js", "src/a.js", "src/node_modules/q.js"],
        ),
        (
            &["**/*.js"],
            &["**/node_modules/"],
            &["dist/x.js", "src/a.js"],
        ),
        (&["*"], &["build/"], &["build"]),
        (
            &["**/*.js", "!dist/"],
            &[],
            &["node_modules/p/i.js", "src/a.js", "src/node_modules/q.js"],
        ),
        (&["node_modules/p/*.js"], &["node_modules/"], &[]),
        (&["src/"], &[], &["src/a.js", "src/node_modules/q.js"]),
        (&["src/"], &["**/node_modules/"], &["src/a.js"]),
        (&["*/"], &["node_modules/", "src/"], &["dist/x.js"]),
        (&["./"], &["**/*.js"], &["build"]),
    ];
    for (patterns, ignore, want) in cases {
        assert_eq!(
            walk(patterns, ignore),
            set(want),
            "{patterns:?} ignore {ignore:?}"
        );
    }
}

// An ignore entry that ends in `/**` prunes the folder itself under either
// `dot` (WALKER_SPEC §3.2): a dot-led name below it is not found.
#[test]
fn an_ignore_that_ends_in_a_globstar_prunes_the_folder() {
    let t = TmpTree::new(
        "prunestar",
        &[
            "node_modules/p/i.js",
            "node_modules/.cache/x",
            "src/a.js",
            "src/.env",
        ],
    );
    for dot in [true, false] {
        let mut opts = WalkOptions::new(t.root());
        opts.dot = dot;
        opts.ignore = vec!["**/node_modules/**".to_string()];
        let patterns = ["**/*.js", "**/.env", "node_modules/.cache/x"];
        let got = t.walk_with(&patterns, opts);
        assert_eq!(got, set(&["src/.env", "src/a.js"]), "dot={dot}");
    }
}

// The ignore set is compiled with `dot` on (WALKER_SPEC §4.4): its wildcards
// match a dot-led name that a positive pattern names, under either `dot`.
#[test]
fn an_ignore_pattern_matches_dot_led_names() {
    let t = TmpTree::new(
        "ignoredot",
        &[".github/ci.yml", "src/b.yml", ".env", "a.js"],
    );
    let named = [".github/*.yml", "src/*.yml", ".env", "a.js"];
    let mut with_bang = named.to_vec();
    with_bang.push("!**/*.yml");
    let cases: [(&[&str], &[&str], &[&str]); 4] = [
        (&named, &["**/*.yml"], &[".env", "a.js"]),
        (&with_bang, &[], &[".env", "a.js"]),
        (&named, &["*.env"], &[".github/ci.yml", "a.js", "src/b.yml"]),
        (&named, &["src/*"], &[".env", ".github/ci.yml", "a.js"]),
    ];
    for dot in [true, false] {
        for (patterns, ignore, want) in cases {
            let mut opts = WalkOptions::new(t.root());
            opts.dot = dot;
            opts.ignore = ignore.iter().map(|s| s.to_string()).collect();
            let got = t.walk_with(patterns, opts);
            assert_eq!(got, set(want), "{patterns:?} ignore {ignore:?} dot={dot}");
        }
    }
}

// A folder the ignore set covers is pruned before it is read, from a seed
// as from the root.
#[cfg(unix)]
#[test]
fn a_seed_under_a_folder_the_ignore_set_covers_is_not_read() {
    use std::os::unix::fs::PermissionsExt;
    let t = TmpTree::new("covered-seed", &["node_modules/p/i.js", "a.js"]);
    let locked = t.root().join("node_modules");
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();
    let walk = |pattern: &str| {
        let opts = WalkOptions {
            cwd: t.root().to_path_buf(),
            ignore: vec!["**/node_modules/**".into()],
            ..WalkOptions::default()
        };
        Walk::new(pattern, opts).unwrap().collect::<Vec<_>>()
    };
    let got: Vec<_> = [
        "node_modules/**/*.js",
        "[n]ode_modules/**/*.js",
        "{node_modules,zz}/**/*.js",
    ]
    .map(|p| (p, walk(p).len()))
    .into();
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
    for (pattern, items) in got {
        assert_eq!(items, 0, "{pattern}");
    }
}
