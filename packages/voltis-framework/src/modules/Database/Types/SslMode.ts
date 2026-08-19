/**
 * TLS posture for a database connection, in libpq's own `sslmode`
 * vocabulary — the names Postgres operators already know,
 * kept exact per the external-standards naming rule.
 *
 *   Disable    — plaintext. Equivalent to the `ssl: false` config
 *                shorthand.
 *   Require    — encrypt, but do not verify the server certificate.
 *   VerifyCa   — encrypt and verify the server certificate against
 *                the configured CA.
 *   VerifyFull — encrypt, verify against the CA, AND verify the
 *                server hostname matches the certificate. The
 *                production recommendation.
 */
export const SslMode = {
    Disable: "disable",
    Require: "require",
    VerifyCa: "verify-ca",
    VerifyFull: "verify-full",
} as const;

export type SslMode = typeof SslMode[keyof typeof SslMode];
