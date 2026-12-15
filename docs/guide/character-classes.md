# Character classes

A class in square brackets, such as `[abc]`, matches exactly one character from a set.

## Sets and ranges

| Write      | Matches one character that is… |
| ---------- | ------------------------------ |
| `[abc]`    | `a`, `b` or `c`                |
| `[a-z]`    | from `a` to `z`                |
| `[a-z0-9]` | a lowercase letter or a digit  |
| `[!abc]`   | anything but `a`, `b` or `c`   |
| `[^abc]`   | the same as `[!abc]`           |

| Pattern         | Path         | Match? |
| --------------- | ------------ | :----: |
| `*.[ch]`        | `main.c`     |   ✓    |
| `*.[ch]`        | `util.h`     |   ✓    |
| `*.[ch]`        | `main.cpp`   |   ✗    |
| `[Rr]EADME.md`  | `README.md`  |   ✓    |
| `[Rr]EADME.md`  | `ReadMe.md`  |   ✗    |
| `file[0-9].txt` | `file1.txt`  |   ✓    |
| `file[0-9].txt` | `file10.txt` |   ✗    |

A class always takes exactly one character, so `file[0-9].txt` does not match `file10.txt`.

A range must go up: `[z-a]` does not compile (`InvalidRange`). Ranges compare code points, so `[a-z]` does not match `X` unless you turn on `caseInsensitive`.

## Not in the set: `[!...]` and `[^...]`

A `!` or `^` right after the `[` turns the set around. The two forms mean the same thing.

| Pattern    | Path           | Match? |
| ---------- | -------------- | :----: |
| `[!abc]`   | `d`            |   ✓    |
| `[!abc]`   | `a`            |   ✗    |
| `[^abc]`   | `a`            |   ✗    |
| `[!_]*.ts` | `index.ts`     |   ✓    |
| `[!_]*.ts` | `_internal.ts` |   ✗    |

## Edge cases

### A class never matches `/`

A class matches inside one name, so not even `[!x]` matches a `/`. A `/` between the brackets is an error (`UnterminatedClass`): the `/` ends the name before the class closes. This holds for `[/]`, `[a/b]`, `[^/]` and `[\/]`.

| Pattern  | Path  |           Match?           |
| -------- | ----- | :------------------------: |
| `a[!x]b` | `ayb` |             ✓              |
| `a[!x]b` | `a/b` |             ✗              |
| `[/]`    |       | error: `UnterminatedClass` |

A `\` can be a member: `[\\]` matches a file name holding `\` on Linux and macOS. On Windows, `\` separates folders, so it never matches there.

### Characters inside the brackets

| Character                       | Inside a class                                                                         |
| ------------------------------- | -------------------------------------------------------------------------------------- |
| `]`                             | closes the class, unless it comes first (see below)                                    |
| `-`                             | a range between two characters; plain at either end or right after a range (`[a-c-e]`) |
| `!`, `^`                        | turn the set around, only right after `[`                                              |
| `\`                             | makes the next character plain                                                         |
| `/`                             | not allowed                                                                            |
| `*` `?` `{` `}` `(` `)` `@` `+` | plain                                                                                  |

| Pattern   | Path | Match? |
| --------- | ---- | :----: |
| `[?*!(]`  | `*`  |   ✓    |
| `[?*!(]`  | `a`  |   ✗    |
| `[-abc]`  | `-`  |   ✓    |
| `[abc-]`  | `-`  |   ✓    |
| `[a\-z]`  | `-`  |   ✓    |
| `[a\-z]`  | `b`  |   ✗    |
| `[\!abc]` | `!`  |   ✓    |
| `[\]]`    | `]`  |   ✓    |

### A `]` right after `[`

A `]` that comes first (right after `[`, `[!` or `[^`) is a member, not the end. So there is no empty class.

| Pattern | Path |           Match?           |
| ------- | ---- | :------------------------: |
| `[]]`   | `]`  |             ✓              |
| `[!]]`  | `a`  |             ✓              |
| `[!]]`  | `]`  |             ✗              |
| `[]-]`  | `-`  |             ✓              |
| `[]`    |      | error: `UnterminatedClass` |
| `[!]`   |      | error: `UnterminatedClass` |

The same rule is why `[!]foo` does not compile. For a name that starts with `!`, write `[\!]foo` or `\!foo`.

### Ranges and case

A range is checked on the characters you wrote, so `[a-A]` is an error even with `caseInsensitive: true`. With that option on, a letter matches in either case.

| Pattern | Path | Options                 |        Match?         |
| ------- | ---- | ----------------------- | :-------------------: |
| `[A-Z]` | `a`  |                         |           ✗           |
| `[A-Z]` | `a`  | `caseInsensitive: true` |           ✓           |
| `[a-A]` |      | `caseInsensitive: true` | error: `InvalidRange` |

### `[!...]` and names that start with `.`

With `dot: false`, a turned-around class at the start of a name does not match a `.`, just as `*` and `?` do not. A class that lists `.` still matches it.

| Pattern        | Path             | `dot: true` | `dot: false` |
| -------------- | ---------------- | :---------: | :----------: |
| `[^x]*`        | `.env`           |      ✓      |      ✗       |
| `src/[^_]*.ts` | `src/.hidden.ts` |      ✓      |      ✗       |
| `[.]*`         | `.env`           |      ✓      |      ✓       |
| `x[^_]`        | `x.`             |      ✓      |      ✓       |

### Classes and braces

A brace item can hold a class. Inside a class, `{`, `}` and `,` are plain, and whichever bracket opens first owns the text up to its own closer: in `{[}]`, the class takes the `}`, so the brace never closes.

| Pattern         | Path    |           Match?           |
| --------------- | ------- | :------------------------: |
| `{[0-9],x}.log` | `1.log` |             ✓              |
| `{[0-9],x}.log` | `x.log` |             ✓              |
| `[{]}`          | `{}`    |             ✓              |
| `{[}]`          |         | error: `UnterminatedBrace` |

### Characters outside ASCII

A class takes one whole character, however many bytes it has in UTF-8, and its members and ranges can be any characters. `caseInsensitive` folds ASCII letters only, so `[é]` does not match `É`.

| Pattern    | Path | Match? |
| ---------- | ---- | :----: |
| `[é]`      | `é`  |   ✓    |
| `[一-龥]`  | `汉` |   ✓    |
| `[!a]`     | `汉` |   ✓    |
| `[!a][!a]` | `汉` |   ✗    |

### Named classes

`[[:alpha:]]` and the other named classes are not supported. It reads as the class `[[:alpha:]` followed by a plain `]`, so it matches `a]` and never `a` alone. Write the ranges yourself: `[0-9]` for `[[:digit:]]`, `[a-zA-Z]` for `[[:alpha:]]`.

| Pattern       | Path | Match? |
| ------------- | ---- | :----: |
| `[[:alpha:]]` | `a`  |   ✗    |
| `[[:alpha:]]` | `a]` |   ✓    |

---

The full rules are in [GLOB_SPEC](https://github.com/shulaoda/globstar/blob/main/references/spec/GLOB_SPEC.md) §8.
