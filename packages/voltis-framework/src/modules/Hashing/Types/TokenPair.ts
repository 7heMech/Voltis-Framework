/**
 * The result of `Hasher.generateToken(...)`.
 *
 *   - `token` is the high-entropy value to send to the user (in a reset
 *     email, an API response, a magic-link URL). Encoded as base64url so
 *     it is safe to drop into a URL without further encoding.
 *   - `hash` is a SHA-256 digest of the token, encoded as hex. This is
 *     the only thing that should ever be persisted to the database. If
 *     the database is compromised, the raw tokens cannot be recovered
 *     from the hashes.
 *
 * Pair with `Hasher.verifyToken(submittedToken, storedHash)` for a
 * timing-safe comparison.
 */
export type TokenPair = {
    readonly token: string;
    readonly hash: string;
};
