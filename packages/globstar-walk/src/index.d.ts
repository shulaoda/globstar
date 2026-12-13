// Type definitions for `@globstar/walk`.
//
// Filesystem walker built on the `@globstar/core` matcher: traverse
// a directory tree and return the file paths matching a glob set.

/**
 * Walker options. A key set to `undefined` keeps its default; an
 * unknown key, or a value of the wrong type, is a `TypeError`. Only own
 * keys are read.
 */
export interface GlobOptions {
  /**
   * Working directory the patterns and ignore globs resolve against,
   * resolved as `path.resolve` does (`""` is the current directory).
   * Default `"."`.
   */
  cwd?: string | undefined;
  /** Match dot-files: names (path segments) that start with `.`. Default `false`. */
  dot?: boolean | undefined;
  /**
   * ASCII-case-insensitive byte comparison. Default `false`. A pattern's
   * literal head is opened as written, so on a case-insensitive file
   * system (macOS and Windows by default) it reaches names spelled in
   * another case, and an `ignore` entry does not hold against it:
   * `.ENV` reaches `.env` past the ignore entry `.env`. Walk such a
   * file system with `true` when the ignore list must hold against
   * patterns from others.
   */
  caseInsensitive?: boolean | undefined;
  /**
   * Follow symlinks when walking directories. A link to a folder the walk
   * already reached through a link on the way down (a cycle) is not
   * descended; the rest of the walk goes on. Folders are told apart by `(dev, ino)`, confirmed by
   * `fs.realpathSync.native`, and by that path alone on Windows. A folder
   * that links reach by several routes is read once per route, so walk a
   * tree that others control with `false`. When `false`, a symlink is
   * emitted as itself when it matches and never descended, except on a
   * path a pattern spells out (`dist` in `dist/**`), which is read
   * through; each entry is judged when its folder is read, so a folder
   * replaced by a symlink after that is read through the link. Default
   * `true` — matches tinyglobby's `followSymbolicLinks`.
   */
  followSymlinks?: boolean | undefined;
  /**
   * Return absolute paths: the resolved `cwd`, a separator and the
   * relative path. Default `false`: paths relative to `cwd`, the text
   * the patterns matched (`src/a.ts`), `/`-separated on every platform
   * and never starting with `./` or `../`, as fast-glob, tinyglobby
   * and `fs.glob` return them.
   */
  absolute?: boolean | undefined;
  /**
   * Extra patterns to exclude (in addition to any `!`-prefixed
   * entries). What an entry matches is left out as if it were not
   * there: a folder with everything inside it, unread. A bare string
   * means a one-element list. An entry may not start with `!` (it would
   * ignore everything else): that is an `InvalidPattern` error.
   */
  ignore?: string | readonly string[] | undefined;
}

/**
 * Concurrent async glob. Each discovered directory schedules its own
 * `fs.readdir` at once, so the reads overlap on libuv's threadpool and
 * do not block the event loop; seeding and following links still make
 * synchronous `lstat`, `stat` and `realpath` calls. It gains most when
 * reads are slow (a cold cache, macOS); with a warm cache on Linux
 * {@link globSync} can be faster. Measure where it matters.
 *
 * Multi-pattern combines via OR. `!`-prefixed patterns auto-split into
 * the ignore set by the parity of their leading `!`s (`!x` is ignored,
 * `!!x` is `x` again — globby reads `!!x` as an ignore too):
 *
 * ```ts
 * await glob("src/**", { cwd: projectRoot });
 * await glob(["src/**", "!src/generated/**"]);
 * await glob("src/**", { ignore: ["src/generated/**"] }); // same thing
 * ```
 *
 * Output is **file paths relative to `cwd`**, `/`-separated, or
 * absolute with `absolute: true`. Directory matches aren't emitted, nor
 * FIFOs, sockets or devices; a pattern or `ignore` entry that ends in `/`
 * matches folders only, and a folder an `ignore` entry matches is skipped
 * unread with everything inside it (`ignore: ["node_modules"]`).
 * Errors reject the returned Promise with a {@link WalkError} (never
 * silent); wrongly-typed patterns or options reject it with a
 * `TypeError`. An option key explicitly set to `undefined` keeps its
 * default.
 */
export function glob(patterns: string | Iterable<string>, options?: GlobOptions): Promise<string[]>;

/**
 * Sync DFS glob: one directory at a time, no promise cost per
 * directory, and fewer listings held at once. Use it when blocking is
 * OK; with a warm cache it can beat {@link glob}.
 *
 * Same options, same `!`-split behavior, same file-only output.
 * Errors throw a {@link WalkError} synchronously; wrongly-typed
 * patterns or options throw a `TypeError`.
 *
 * ```ts
 * for (const p of globSync("src/**", { cwd: projectRoot, absolute: true })) {
 *   compile(p);
 * }
 * ```
 */
export function globSync(patterns: string | Iterable<string>, options?: GlobOptions): string[];

/**
 * Thrown by {@link glob} / {@link globSync}. Discriminate via
 * `.kind`:
 *
 * - `"InvalidPattern"` — a pattern failed to compile. `.pattern` is
 *   the offending pattern, `.reason` is the parser's message and
 *   `.cause` the `GlobError` itself (its `index` and offsets refer to
 *   the member as the walker compiled it, not to your list). An
 *   ignore entry that starts with `!` is refused with no `.cause`. A
 *   pattern or ignore entry longer than `MAX_PATTERN_LEN` bytes as
 *   written is refused before it is read (a `TooLong` `.cause`), and
 *   `.pattern` is its first 64 characters and `…`.
 * - `"Io"` — a `readdir` / `stat` failed during traversal (missing
 *   `cwd`, EACCES, …). A folder removed or made a file after its
 *   parent listed it is left out, not an error. `.path` is the
 *   directory we tried to read (for a seed's `lstat`, the path it
 *   tried), `.cause` is the underlying Node error.
 *
 * The async path rejects the returned Promise; the sync path throws.
 *
 * ```ts
 * try {
 *   await glob("src/**", { cwd: "./does-not-exist" });
 * } catch (e) {
 *   if (e instanceof WalkError && e.kind === "Io") {
 *     console.error(`cannot read ${e.path}:`, e.cause?.message);
 *   } else {
 *     throw e;
 *   }
 * }
 * ```
 */
export class WalkError extends Error {
  readonly name: "WalkError";
  readonly kind: "InvalidPattern" | "Io";
  /** Path that triggered the error (set when `kind === "Io"`). */
  readonly path?: string;
  /** Pattern that failed to compile (set when `kind === "InvalidPattern"`). */
  readonly pattern?: string;
  /** Compile reason (set when `kind === "InvalidPattern"`). */
  readonly reason?: string;
  /** Underlying error: the Node error for `"Io"`, the `GlobError` for `"InvalidPattern"` (none for a refused `!` ignore entry). */
  readonly cause?: Error;
  constructor(kind: "InvalidPattern" | "Io", info?: Record<string, unknown>);
  /** The fields worth logging: `name`, `kind`, `message` and the set ones of `pattern`, `reason`, `path` (not `cause`). */
  toJSON(): {
    name: "WalkError";
    kind: "InvalidPattern" | "Io";
    message: string;
    pattern?: string;
    reason?: string;
    path?: string;
  };
}
