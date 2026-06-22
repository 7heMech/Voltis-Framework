/**
 * What a derived key will be used for. This is a **key-separation**
 * discriminant: the same root `APP_KEY` and the same purpose must
 * produce *cryptographically independent* keys for distinct
 * primitives.
 *
 * Why it exists: HKDF-Expand truncates one deterministic `(PRK, info)`
 * stream to the requested length, so a 32-byte derivation for an
 * AES-256-GCM key and a 32-byte derivation for an HMAC-SHA256 signing
 * key would be **byte-for-byte identical** under the same purpose —
 * neither the length nor the consuming primitive enters the `info`
 * string. Feeding one secret to two different primitives breaks a
 * baseline cryptographic-hygiene rule. `KeyManager` mixes this usage
 * into both the HKDF `info` namespace (`voltis.encryption:*` vs
 * `voltis.signing:*`) and the derived-key cache key, so encryption and
 * signing keys are independent even when purpose and length coincide.
 *
 * Internal — never exported to userland and never embedded in a
 * payload. The encryption usage's `info`-string output is wire-format
 * frozen (see `KeyManager`); the signing usage arrived with the `vs1`
 * signed-token scheme and has no pre-existing tokens to stay
 * compatible with.
 */
export const KeyUsage = {
    Encryption: "encryption",
    Signing:    "signing",
} as const;

export type KeyUsage = typeof KeyUsage[keyof typeof KeyUsage];
