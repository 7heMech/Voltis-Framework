/**
 * All regular expressions used by the validation module's string and
 * password rules, gathered in one place so future tweaks (e.g.
 * tightening the email pattern, adopting a stricter MAC variant) land
 * in a single reviewable file rather than scattered across rule
 * classes.
 *
 * Naming convention: each key describes the SHAPE the pattern asserts,
 * not the rule that uses it — so `basicEmail` rather than `emailRule`.
 *
 * Pattern flavours:
 *  - `match*` / format patterns (e.g. `basicEmail`, `uuid`, `slug`) are
 *    anchored with `^...$` and intended to match the WHOLE input.
 *  - `contains*` patterns are unanchored and intended for
 *    "does the input contain at least one X" checks (used by the
 *    password composition rules).
 *
 * The `as const` is deliberate: it freezes the keys so callers always
 * get the same `RegExp` instance, and it lets editors auto-complete
 * pattern names at the use site.
 */
export const StringPatterns = {
    // Email — `basicEmail` is the WHATWG-style HTML5 email pattern.
    // `strictEmail` requires at least one dot in the domain and
    // disallows IP-literal hosts (used when `email({ strict: true })`
    // or `email({ noWarnings: true })` is set).
    basicEmail:  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/,
    strictEmail: /^[a-zA-Z0-9!#$%&'*+\-/=?^_`{|}~]+(?:\.[a-zA-Z0-9!#$%&'*+\-/=?^_`{|}~]+)*@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$/,

    // Identifiers
    ulid: /^[0-9A-HJKMNP-TV-Z]{26}$/,
    uuid: /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$/,

    // URL-style strings.
    //
    // The previous form `/^[a-z0-9]+(?:-[a-z0-9]+)*$/` matches the
    // classic `A+(BA+)*` shape that static ReDoS scanners flag as
    // potentially catastrophic. In practice V8 handles it in linear
    // time because the inner and outer `[a-z0-9]+` ranges are forced
    // disjoint by the mandatory `-` separator, but the structure
    // requires a maintainer or scanner to re-prove that property
    // every time the file is reviewed.
    //
    // The form below is linear by construction and obviously so —
    // each iteration of the group consumes exactly one or two
    // characters (`[a-z0-9]` alone, or `-` followed by `[a-z0-9]`)
    // and the character classes do not overlap across the boundary,
    // so no backtracking path exists. It also preserves the original
    // semantics exactly: non-empty, starts and ends with an
    // alphanumeric, hyphens only as single internal separators
    // (consecutive hyphens like `foo--bar` are rejected — a property
    // a more obvious-looking rewrite such as
    // `^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$` would silently lose).
    slug: /^[a-z0-9](?:-?[a-z0-9])*$/,

    // Network
    macAddress: /^(?:[0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2}$|^(?:[0-9A-Fa-f]{4}\.){2}[0-9A-Fa-f]{4}$/,
    ipv4:       /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])$/,
    ipv6:       /^(?:(?:[0-9A-Fa-f]{1,4}:){7}[0-9A-Fa-f]{1,4}|(?:[0-9A-Fa-f]{1,4}:){1,7}:|(?:[0-9A-Fa-f]{1,4}:){1,6}:[0-9A-Fa-f]{1,4}|(?:[0-9A-Fa-f]{1,4}:){1,5}(?::[0-9A-Fa-f]{1,4}){1,2}|(?:[0-9A-Fa-f]{1,4}:){1,4}(?::[0-9A-Fa-f]{1,4}){1,3}|(?:[0-9A-Fa-f]{1,4}:){1,3}(?::[0-9A-Fa-f]{1,4}){1,4}|(?:[0-9A-Fa-f]{1,4}:){1,2}(?::[0-9A-Fa-f]{1,4}){1,5}|[0-9A-Fa-f]{1,4}:(?::[0-9A-Fa-f]{1,4}){1,6}|:(?::[0-9A-Fa-f]{1,4}){1,7}|::)$/,

    // Character class — full-match
    alpha:        /^[a-zA-Z]+$/,
    alphaNumeric: /^[a-zA-Z0-9]+$/,
    alphaDash:    /^[a-zA-Z0-9_-]+$/,

    // Password composition checks — unanchored "contains at least one"
    containsLetter:    /[a-zA-Z]/,
    containsLowercase: /[a-z]/,
    containsUppercase: /[A-Z]/,
    containsDigit:     /[0-9]/,
    containsSymbol:    /[^a-zA-Z0-9\s]/,

    // Unicode category — used by the spoof-check email option to detect
    // any non-Latin letter character.
    unicodeLetter: /\p{L}/u,
} as const;
