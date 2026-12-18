//! The Rust side of `scripts/ecosystem/generate.mjs`: each case of another
//! library's suite answered by every Rust matcher the benchmarks compare
//! against, at the versions `Cargo.lock` pins. globstar answers on the JS
//! side, and the corpus runners check its Rust twin on every row.
//!
//! One request per line, tab-separated: `<ci>` (`0`/`1`), the pattern,
//! the path, escaped as `\\`, `\t`, `\n`. One answer line per request:
//! `globset`, `fast-glob`, `wax`, each `match`, `no-match`, `error:<text>`
//! (the library refused the pattern) or `panic`. globset runs with
//! `literal_separator`, `backslash_escape` and `empty_alternates`, the
//! configuration closest to this dialect; the generator masks the rows a
//! library cannot be asked about.

use std::io::{self, BufRead, Write};
use std::panic::{self, AssertUnwindSafe};
use std::path::Path;

use wax::Program as _;

fn main() {
    // A panicking library is an answer, not the end of the run.
    panic::set_hook(Box::new(|_| {}));
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = io::BufWriter::new(stdout.lock());
    for line in stdin.lock().lines() {
        let line = match line {
            Ok(l) => l,
            Err(_) => break,
        };
        if line.is_empty() {
            continue;
        }
        let cols: Vec<&str> = line.split('\t').collect();
        if cols.len() != 3 || cols[0].len() != 1 {
            writeln!(out, "bad-request").expect("stdout write");
            continue;
        }
        let ci = cols[0] == "1";
        let pattern = unescape(cols[1]);
        let path = unescape(cols[2]);
        let answers = [
            guarded(|| globset_answer(&pattern, &path, ci)),
            guarded(|| verdict(fast_glob::glob_match(&pattern, &path))),
            guarded(|| wax_answer(&pattern, &path)),
        ];
        writeln!(out, "{}", answers.join("\t")).expect("stdout write");
    }
    out.flush().expect("stdout flush");
}

fn guarded(f: impl FnOnce() -> String) -> String {
    panic::catch_unwind(AssertUnwindSafe(f)).unwrap_or_else(|_| "panic".to_string())
}

fn verdict(matched: bool) -> String {
    if matched { "match" } else { "no-match" }.to_string()
}

fn globset_answer(pattern: &str, path: &str, ci: bool) -> String {
    let built = globset::GlobBuilder::new(pattern)
        .literal_separator(true)
        .backslash_escape(true)
        .empty_alternates(true)
        .case_insensitive(ci)
        .build();
    match built {
        Ok(g) => verdict(g.compile_matcher().is_match(Path::new(path))),
        Err(e) => error(&e.kind().to_string()),
    }
}

fn wax_answer(pattern: &str, path: &str) -> String {
    match wax::Glob::new(pattern) {
        Ok(g) => verdict(g.is_match(Path::new(path))),
        Err(e) => error(&e.to_string()),
    }
}

/// On one line, short enough for a corpus comment.
fn error(text: &str) -> String {
    let flat: String = text
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(80)
        .collect();
    format!("error:{flat}")
}

fn unescape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        match chars.next() {
            Some('\\') => out.push('\\'),
            Some('t') => out.push('\t'),
            Some('n') => out.push('\n'),
            Some(other) => {
                out.push('\\');
                out.push(other);
            }
            None => out.push('\\'),
        }
    }
    out
}
