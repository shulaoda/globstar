/**
 * Matcher options. A key set to `undefined` keeps its default; an
 * unknown key, or a flag that is not a boolean, throws a `TypeError`.
 * Only own keys are read.
 */
export interface GlobstarOptions {
  /** Match dot-files. Default `true` at the matcher layer. */
  dot?: boolean | undefined;
  /** Match letters in any case, `é` and `É` included. Default `false`. */
  caseInsensitive?: boolean | undefined;
}

/**
 * Compile one or more glob patterns into a path predicate (no
 * filesystem access — pure string matching).
 *
 * Multi-pattern combines via OR (a pattern given twice counts once),
 * so a list cannot hold a `!` pattern. Include/exclude filtering is
 * the walker layer's job (`@globstar/walk` auto-splits `!`-patterns
 * into its ignore set).
 *
 * ```ts
 * const m = globstar("src/**");
 * m("src/foo.ts");                     // true
 * m("lib/foo.ts");                     // false
 *
 * // Plug into Array.filter directly:
 * paths.filter(globstar(["src/**", "lib/**"]));
 *
 * // Single negated pattern flips the predicate:
 * const notTest = globstar("!*.test.ts");
 * notTest("a.ts");          // true
 * notTest("a.test.ts");     // false
 * ```
 *
 * Throws a {@link GlobError} if any pattern fails to compile (a list
 * member's error carries its `index`) or a list holds a negated pattern
 * (`"NegatedInUnion"`), and a `TypeError` if a pattern
 * is not a string or holds a lone surrogate, or the options are not a
 * plain object of known boolean flags.
 */
export function globstar(
  patterns: string | Iterable<string>,
  options?: GlobstarOptions,
): (input: string) => boolean;

/**
 * Result of {@link Matcher.matchDir} — what the pattern set says about a
 * directory `d`: whether `d` matches, and whether some or every path
 * `d/…` below it does, with `…` not empty. `d` matches when its path
 * does, or when `d/` does with the empty name after the `/` left by a
 * written `/` or a `**`: `src/` and `src/**` match the directory `src`,
 * and `src/*` does not (GLOB_SPEC §15). A walker reads the three facts
 * according to the role the pattern plays. Mirrors the Rust crate's
 * `DirMatch`.
 */
export declare class DirMatch {
  private constructor();
  /** The verdict's name, the variant of the Rust enum. */
  readonly kind:
    | "Match"
    | "Pruned"
    | "Descend"
    | "DescendAndMatch"
    | "DescendAll"
    | "DescendAllAndMatch";
  /** Does the directory match, by its path or by a written `/` or `**`? */
  matches(): boolean;
  /**
   * May some path below the directory match? `false` is a guarantee
   * that none does: a walker selecting files can skip the directory,
   * and one excluding files needs no more tests below it.
   */
  mayMatchBelow(): boolean;
  /**
   * Does every path below the directory match? `match(dir === "" ? s :
   * dir + "/" + s)` holds for every `s` of one or more non-empty
   * segments. `true` is a guarantee; `false` means "not all, or not
   * provable". Always `false` under `dot: false` for a pattern without
   * `!`, where no wildcard matches the dot-led names below. A walker
   * excluding files may skip the directory whole only when this holds.
   * Implies `mayMatchBelow`.
   */
  matchesAllBelow(): boolean;
}

/** Compiled pattern set returned by {@link compileMatcher}. */
export interface Matcher {
  /**
   * Full-path match — same predicate {@link globstar} returns. The path
   * is matched as given: with `dot: true` the names `.` and `..` are
   * plain bytes, so `src/**` matches `src/../secret.txt`; normalize
   * paths from outside first. Throws a `TypeError` on non-string input.
   */
  match(input: string): boolean;
  /**
   * Directory-level verdict for walker pruning (see {@link DirMatch}).
   * Trailing separators are ignored: `src`, `src/` and `src//` ask
   * about the same directory, and `""` is the root. A negated pattern
   * always lets the walk go on, and covers a directory where its body
   * prunes it. Throws a `TypeError` on non-string input.
   */
  matchDir(input: string): DirMatch;
  /**
   * Literal path prefixes a walker can seed traversal from: for each
   * expansion of the pattern's braces, its literal head up to its last
   * whole segment, with heads a shorter one covers removed
   * (`{src,lib}/index.ts` gives `lib/index.ts` and `src/index.ts`). The
   * heads are spelled with `/` and in the pattern's case:
   * every match starts with one of them, except that with
   * `caseInsensitive` a match may differ in case, and on Windows in its
   * separators. An empty prefix means the root. Past a size bound, a
   * head is a shorter prefix that still holds (GLOB_SPEC §17).
   */
  staticPrefixes(): string[];
}

/**
 * Compile one or more glob patterns into a {@link Matcher} — the
 * walker-facing surface with directory pruning (`matchDir`) and
 * traversal seeding (`staticPrefixes`) alongside the plain `match`
 * predicate. `@globstar/walk` is built on this.
 *
 * Throws a {@link GlobError} if any pattern fails to compile (a list
 * member's error carries its `index`) or a list holds a negated pattern
 * (`"NegatedInUnion"`), and a `TypeError` if a pattern
 * is not a string or holds a lone surrogate, or the options are not a
 * plain object of known boolean flags.
 */
export function compileMatcher(
  patterns: string | Iterable<string>,
  options?: GlobstarOptions,
): Matcher;

/**
 * The pattern that matches `text` as written: a `\` before each of
 * `* ? [ ] { } , \` and before a `!` at the start (GLOB_SPEC §18).
 * Use it to put a name or folder you did not write into a pattern. On
 * Windows, where `\` is a separator in a path, each `\` becomes `/`, so a
 * native path goes in as it is.
 *
 * ```ts
 * escape("my[app]");                    // "my\\[app\\]"
 * globstar(`${escape(root)}/**`);
 * ```
 *
 * Throws a `TypeError` if `text` is not a string.
 */
export function escape(text: string): string;

/** A pattern cut by {@link splitPrefix}. */
export interface Split {
  /** The pattern starts with an odd run of `!`: `prefix` and `rest` describe what it excludes. */
  negated: boolean;
  /** The literal segments before the cut, escapes removed: a path that ends in `/`, the whole body when every segment is literal, or empty. */
  prefix: string;
  /** The pattern from the cut on, never negated; empty when every segment is literal. */
  rest: string;
}

/**
 * `pattern` cut where its first segment with a wildcard, a class or a
 * brace starts (GLOB_SPEC §19). Braces are not expanded, and a leading
 * `!` run is read apart. The parts give the pattern back:
 * `(negated ? "!" : "") + escape(prefix) + rest` matches what `pattern`
 * does, so a pattern moves to another folder by joining that folder to
 * `prefix` first.
 *
 * ```ts
 * splitPrefix("../shared/src/*.ts");
 * // { negated: false, prefix: "../shared/src/", rest: "*.ts" }
 * splitPrefix("!src/*.test.ts");
 * // { negated: true, prefix: "src/", rest: "*.test.ts" }
 * ```
 *
 * Throws a {@link GlobError} when `pattern` does not compile, and a
 * `TypeError` when it is not a string.
 */
export function splitPrefix(pattern: string): Split;

/**
 * Thrown by {@link globstar}, {@link compileMatcher} and
 * {@link splitPrefix} when a pattern fails to compile. `.kind` carries the specific failure mode.
 *
 * ```ts
 * try {
 *   globstar("[unclosed");
 * } catch (e) {
 *   if (e instanceof GlobError) console.error(e.kind, e.message);
 * }
 * ```
 */
export class GlobError extends Error {
  readonly name: "GlobError";
  readonly kind:
    | "Empty"
    | "TooLong"
    | "UnterminatedClass"
    | "UnterminatedBrace"
    | "TrailingBackslash"
    | "EscapedSeparator"
    | "BraceNestingTooDeep"
    | "InvalidRange"
    | "EmptyPatternSet"
    | "NegatedInUnion";
  /**
   * Where the offending construct starts, as a string index (UTF-16 code
   * units, as `slice` counts), for "InvalidRange" the range's start.
   */
  readonly at?: number;
  /** Pattern length in UTF-8 bytes, for "TooLong". */
  readonly len?: number;
  /** The limit that was passed, for "TooLong" and "BraceNestingTooDeep". */
  readonly max?: number;
  /** Range bounds for "InvalidRange", as code points. */
  readonly low?: number;
  readonly high?: number;
  /**
   * For an error from one member of a pattern list: the member's position,
   * counting every member given. Offsets count in that member.
   */
  readonly index?: number;
  /** The negated member, for "NegatedInUnion". */
  readonly pattern?: string;
  constructor(kind: GlobError["kind"], info?: Record<string, unknown>);
  /** The kind, the message and the set fields, for logging. */
  toJSON(): {
    name: "GlobError";
    kind: GlobError["kind"];
    message: string;
    at?: number;
    len?: number;
    max?: number;
    low?: number;
    high?: number;
    index?: number;
    pattern?: string;
  };
}

/** The longest pattern accepted, in bytes (`"TooLong"`). */
export declare const MAX_PATTERN_LEN: 65536;
/** How deep braces may nest (`"BraceNestingTooDeep"`). */
export declare const MAX_BRACE_NESTING: 32;
