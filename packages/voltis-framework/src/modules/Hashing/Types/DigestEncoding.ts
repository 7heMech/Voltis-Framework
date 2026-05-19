/**
 * Output encodings for digest, HMAC, and token APIs.
 *
 *   - `hex`        — default for debugging, logging, DB storage of digests.
 *   - `base64`     — binary-safe transport (email payloads, headers).
 *   - `base64url`  — URLs, JWTs, cookies, magic links. Same alphabet as
 *                    base64 with `+` → `-`, `/` → `_`, and no `=` padding.
 *                    Use this for anything that will appear in a URL.
 *
 * These map 1:1 to the `BinaryToTextEncoding` values supported by
 * `Bun.CryptoHasher.digest()` and `node:crypto.Hash.digest()`, so no
 * encoding remapping happens internally.
 */
export const DigestEncoding = {
    Hex:       "hex",
    Base64:    "base64",
    Base64Url: "base64url",
} as const;

export type DigestEncoding = typeof DigestEncoding[keyof typeof DigestEncoding];
