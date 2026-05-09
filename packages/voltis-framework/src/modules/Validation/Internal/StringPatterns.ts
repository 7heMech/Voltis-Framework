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

    // URL-style strings
    slug: /^[a-z0-9]+(?:-[a-z0-9]+)*$/,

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
