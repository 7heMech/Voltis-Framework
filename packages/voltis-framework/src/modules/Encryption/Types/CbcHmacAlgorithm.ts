/**
 * HMAC algorithm choices for the AES-256-CBC driver's encrypt-then-MAC
 * authentication step. Embedded per-payload as the envelope's
 * `mac_alg` field, so changing the configured value affects only new
 * encryptions — old payloads keep verifying with their embedded
 * algorithm forever.
 *
 * Restricted to the SHA-2 family; HMAC-MD5 / HMAC-SHA1 are not
 * exposed because CBC + HMAC-MD5 has no remaining legitimate use case
 * and shipping them would invite misconfiguration.
 */
export const CbcHmacAlgorithm = {
    Sha256: "sha256",
    Sha384: "sha384",
    Sha512: "sha512",
} as const;

export type CbcHmacAlgorithm = typeof CbcHmacAlgorithm[keyof typeof CbcHmacAlgorithm];
