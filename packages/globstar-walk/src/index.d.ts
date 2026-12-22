/**
 * Walker options. An unknown key or a value of the wrong type is a
 * `TypeError`; a key set to `undefined` keeps its default.
 */
export interface GlobOptions {
  /** The folder to walk, resolved as `path.resolve` does. Default `"."`. */
  cwd?: string | undefined;
  /**
   * Whether wildcards match a leading `.`. Default `false`. In patterns
   * that leave files out, `!` patterns and `ignore`, wildcards match such
   * names under either value.
   */
  dot?: boolean | undefined;
  /**
   * Whether matching ignores case, `ignore` included. Default `false`.
   * When `true`, the walk lists every folder on the way, so it finds each
   * spelling on any disk and returns names as the folder lists them. When
   * `false`, the fixed start of a pattern is opened as written, so on
   * macOS or Windows it reaches a name spelled otherwise, past an ignore
   * entry that only `true` folds (`.ENV` past `.env`).
   */
  caseInsensitive?: boolean | undefined;
  /**
   * Follow symlinks. Default `true`. A followed link that points to
   * nothing is skipped. A link to a folder that a link on the way down
   * already entered is not descended, so a cycle ends, but a folder that
   * links reach by several routes is read once per route: walk a tree
   * that others control with `false`, which returns a link as itself and
   * enters one only when a pattern goes on below it (`dist/**` enters a
   * link `dist`). An entry is judged when its folder is read, so `false`
   * is no guard against a folder replaced by a link during the walk.
   */
  followSymlinks?: boolean | undefined;
  /**
   * Return absolute paths, with the platform's separator, as
   * `path.resolve(cwd, file)` gives them. Default `false`: paths relative
   * to `cwd`, the text the patterns matched (`src/a.ts`), `/`-separated on
   * every platform.
   */
  absolute?: boolean | undefined;
  /**
   * More patterns for files to leave out, as `!` patterns do: a file one
   * matches is not returned. A folder is skipped unread when everything
   * inside it is left out, as with `dist/**` or `dist/`. An entry may not
   * start with `!`.
   */
  ignore?: string | readonly string[] | undefined;
}

/**
 * The files under `cwd` that match any of `patterns`; a pattern with an
 * odd count of leading `!` leaves out what it matches (`!!x` is `x`).
 * Folders, FIFOs, sockets and devices are never returned. Folders are
 * read concurrently on libuv's threadpool; with a warm cache
 * {@link globSync} can be faster. Rejects with a {@link WalkError}, or a
 * `TypeError` for arguments of the wrong type or a pattern that holds a
 * lone surrogate.
 *
 * ```ts
 * await glob(["src/**", "!src/generated/**"], { cwd: projectRoot });
 * ```
 */
export function glob(patterns: string | Iterable<string>, options?: GlobOptions): Promise<string[]>;

/** {@link glob}, one folder at a time, blocking; it throws where `glob` rejects. */
export function globSync(patterns: string | Iterable<string>, options?: GlobOptions): string[];

/**
 * Thrown by {@link globSync}, and the reason {@link glob} rejects.
 *
 * - `"InvalidPattern"`: a pattern is not valid. `.pattern` is the
 *   pattern as written (its first 64 characters and `…` when over
 *   `MAX_PATTERN_LEN` bytes), `.reason` says what is wrong, `.cause`
 *   is the `GlobError`, whose offsets count in the pattern as the walker
 *   read it. There is no `.cause` when the walker refuses the pattern
 *   itself, as one that starts with `/` or goes above `cwd` with `..`.
 * - `"Io"`: a folder or path could not be read (a missing `cwd`,
 *   `EACCES`). `.path` names it and `.cause` is the Node error. A folder
 *   removed after its parent listed it is left out, not an error.
 */
export class WalkError extends Error {
  readonly name: "WalkError";
  readonly kind: "InvalidPattern" | "Io";
  readonly path?: string;
  readonly pattern?: string;
  readonly reason?: string;
  readonly cause?: Error;
  constructor(kind: "InvalidPattern" | "Io", info?: Record<string, unknown>);
  /** `name`, `kind`, `message` and the set ones of `pattern`, `reason` and `path`. */
  toJSON(): {
    name: "WalkError";
    kind: "InvalidPattern" | "Io";
    message: string;
    pattern?: string;
    reason?: string;
    path?: string;
  };
}
