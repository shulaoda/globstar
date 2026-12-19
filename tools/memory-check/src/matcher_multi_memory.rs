//! What a union keeps once it has matched every bench path, against
//! globset and wax; with `--peak`, the most its build and those matches
//! held at once.

use std::path::Path;

use globstar::Glob;
use wax::Program as _;

#[path = "../../../crates/globstar/benches/common/mod.rs"]
mod common;
mod counter;
use common::{PATHS, SETS, globset_set};
use counter::kept_and_peak;

const TRIALS: usize = 9;

fn main() {
    let peak = std::env::args().any(|a| a == "--peak");
    let cell = |(kept, most): (usize, usize)| if peak { most } else { kept };

    println!(
        "{:<18} {:>3} {:>12} {:>12} {:>12}",
        "Pattern set", "N", "globstar", "globset", "wax"
    );
    println!("{:-<18} {:->3} {:->12} {:->12} {:->12}", "", "", "", "", "");

    for (label, patterns) in SETS.iter() {
        let globstar = cell(kept_and_peak(
            TRIALS,
            &PATHS,
            || Glob::union(patterns.iter().copied()).expect("globstar parse"),
            |g, p| g.is_match(p.as_bytes()),
        ));
        let globset = cell(kept_and_peak(
            TRIALS,
            &PATHS,
            || globset_set(patterns),
            |g, p| g.is_match(Path::new(p)),
        ));
        let wax = cell(kept_and_peak(
            TRIALS,
            &PATHS,
            || wax::any(patterns.iter().copied()).expect("wax parse"),
            |g, p| g.is_match(p),
        ));
        let n = patterns.len();
        println!("{label:<18} {n:>3} {globstar:>12} {globset:>12} {wax:>12}");
    }
}
