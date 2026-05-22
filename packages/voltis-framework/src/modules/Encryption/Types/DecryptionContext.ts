import type { EncryptionAlgorithm } from "@voltis/modules/Encryption/Types/EncryptionAlgorithm";

/**
 * Metadata returned by `Lockbox.inspect(token)` — describes a payload
 * without decrypting it. Useful for diagnostics ("which kid is this?",
 * "was this encrypted under a rotated key?") and for re-encryption
 * planners that need to know what they're about to re-wrap.
 *
 *   - `usedKid`        — the `kid` field embedded in the payload.
 *   - `usedAlgorithm`  — the `alg` field embedded in the payload.
 *   - `wasRotated`     — `true` if the matching key is one of the
 *                        APP_PREVIOUS_KEYS entries (not the current
 *                        APP_KEY). `Lockbox.usesCurrentKey()` is the
 *                        inverse-and-narrower check.
 *   - `purpose`        — the `purpose` field embedded in the payload,
 *                        or `null` for default-purpose payloads.
 *   - `payloadVersion` — the `v` field embedded in the payload, for
 *                        format-migration tooling.
 */
export type DecryptionContext = {
    readonly usedKid:        string;
    readonly usedAlgorithm:  EncryptionAlgorithm;
    readonly wasRotated:     boolean;
    readonly purpose:        string | null;
    readonly payloadVersion: number;
};
