/**
 * How a cookie's value is protected on the wire.
 *
 *   - `Auto`      — defer to policy (the default for `Cookie.create`). The
 *                   `CookieManager` resolves it at flush: encrypted unless the
 *                   name is in the plaintext exception list (or encryption is
 *                   disabled), in which case plain. This is what lets the
 *                   common path stay unified — userland rarely picks a mode.
 *   - `Encrypted` — value is AEAD-encrypted (hidden + tamper-evident).
 *   - `Signed`    — value stays readable (recoverable by client JS) but carries
 *                   a MAC, so tampering is detectable. For values a frontend or
 *                   edge worker must read (feature flags, a locale).
 *   - `Plain`     — value written verbatim, no protection. For cookies that
 *                   must be plain by contract (e.g. a JS-readable token).
 *
 * The plaintext exception list (`http.cookies.except`) wins over an explicit
 * mode: a name on it is always written plain, so `Encrypted` / `Signed` on an
 * excepted name is ignored (downgraded to plain with a warning) because excepted
 * names are read back verbatim on the inbound leg. Remove the name from `except`
 * to protect it.
 *
 * On read, `request.cookie(name)` transparently handles `Auto` / `Encrypted` /
 * `Plain`; `Signed` cookies are read explicitly via `request.signedCookie(name)`.
 */
export const CookieProtection = {
    Auto:      "auto",
    Encrypted: "encrypted",
    Signed:    "signed",
    Plain:     "plain",
} as const;

export type CookieProtection = typeof CookieProtection[keyof typeof CookieProtection];
