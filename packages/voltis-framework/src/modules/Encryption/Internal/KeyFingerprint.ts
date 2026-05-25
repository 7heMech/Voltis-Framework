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
     * of truth. Changing this value is a wire-format break — all
     * existing encrypted payloads carry kids of this exact length
     * and the serializer's structural validation rejects mismatches.
     */
    public static readonly FINGERPRINT_LENGTH_HEX: number = 16;

    public static compute(rootKeyMaterial: Buffer): string
    {
        return Hasher.sha256(rootKeyMaterial).slice(0, this.FINGERPRINT_LENGTH_HEX);
    }
}
