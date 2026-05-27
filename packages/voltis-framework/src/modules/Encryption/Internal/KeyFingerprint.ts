import { Hasher } from "@voltis/modules/Hashing/Hasher";

/**
 * Computes the `kid` (key fingerprint) embedded in every encrypted
 * payload — the short identifier used to look up which APP_KEY
 * produced a given payload, O(1) across rotations.
 *
 * Format choice: **first 16 hex characters of SHA-256 over the root
 * APP_KEY material** (8 bytes / 64 bits). The fingerprint is over
 * the root key, not the per-purpose derived key, so a single kid
 * identifies all data encrypted under a given APP_KEY regardless of
 * `forPurpose(...)` selection. When APP_KEY rotates, every derived
 * key rotates with it — defence in depth.
 *
 * Why 64 bits: at this length collision concerns are mathematically
 * dead — birthday-50% sits at ~4 billion keys, which no realistic
 * APP_PREVIOUS_KEYS list will ever approach. The per-payload cost is
 * ~13 base64url-encoded bytes (vs 5 at the historical 24-bit
 * length), which is rounding error in any envelope it lives in.
 * 64 bits is the universally-accepted "stop worrying about
 * collisions" threshold for non-cryptographic identifiers.
 *
 * The kid remains a lookup hint, not an authentication primitive —
 * any lookup miss (whether collision-induced or operator error) is
 * caught at decrypt time by the cipher's auth tag (the wrong key
 * produces a tag mismatch, surfacing as `TamperedPayloadError`).
 */
export class KeyFingerprint
{
    public static readonly displayName: string = "KeyFingerprint";

    /**
     * Number of hex characters in the fingerprint. Frozen at 16 for
     * v1 (= 64 bits, 8 bytes); documented as a constant so the
     * payload-format spec and the implementation share one source
     * of truth.
     *
     * **Wire-format constant — changeable only via a v2 migration.**
     * The serializer's structural validation enforces this exact
     * length on every payload's `kid` field, and the framework's
     * lookup map is keyed by 16-char fingerprints throughout. To
     * change this value safely, route through `EnvelopeFields.PAYLOAD_VERSION`
     * — keep the v1 length here for the v1 decode path, ship the
     * new length under a v2 fingerprint constant, and add v2 to
     * `EnvelopeFields.SUPPORTED_VERSIONS`. Old payloads keep
     * decoding under v1 forever; new payloads encode under v2 with
     * the new fingerprint length.
     */
    public static readonly FINGERPRINT_LENGTH_HEX: number = 16;

    public static compute(rootKeyMaterial: Buffer): string
    {
        // Wire-format constant — changeable only via a v2 migration.
        //
        // The kid format is defined as "first 16 hex characters of
        // SHA-256 over the root key material". Both the hash function
        // (SHA-256) and the truncation length (FINGERPRINT_LENGTH_HEX)
        // are load-bearing — substituting a different hash (SHA-512,
        // BLAKE3, etc.) as an in-place edit would silently produce
        // different kids for the same APP_KEY, and every previously-
        // encrypted payload would throw KeyNotFoundError because the
        // lookup map wouldn't match.
        //
        // To change the hash function (or the truncation length)
        // safely, ship it under a new PAYLOAD_VERSION the same way
        // any other wire-format change goes through — see the v1/v2
        // migration recipe documented on FINGERPRINT_LENGTH_HEX.
        return Hasher.sha256(rootKeyMaterial).slice(0, this.FINGERPRINT_LENGTH_HEX);
    }
}
