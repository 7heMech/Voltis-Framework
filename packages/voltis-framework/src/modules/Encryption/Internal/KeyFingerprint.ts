import { Hasher } from "@voltis/modules/Hashing/Hasher";

/**
 * Computes the `kid` (key fingerprint) embedded in every encrypted
 * payload — the short identifier used to look up which APP_KEY
 * produced a given payload, O(1) across rotations.
 *
 * Format choice: **first 6 hex characters of SHA-256 over the root
 * APP_KEY material** (3 bytes / 24 bits). The fingerprint is over
 * the root key, not the per-purpose derived key, so a single kid
 * identifies all data encrypted under a given APP_KEY regardless of
 * `forPurpose(...)` selection. When APP_KEY rotates, every derived
 * key rotates with it — defence in depth.
 *
 * Trade-off at 24 bits: collision probability between an APP_KEY and
 * an APP_PREVIOUS_KEYS entry is ~N/16M. For N ≤ 100 rotated keys
 * this is well below any practical concern, and any collision that
 * does occur is caught at decrypt time by the cipher's auth tag
 * (the wrong key produces a tag mismatch, surfacing as
 * `TamperedPayloadError`). The kid is a lookup hint, not an
 * authentication primitive.
 */
export class KeyFingerprint
{
    public static readonly displayName: string = "KeyFingerprint";

    /**
     * Number of hex characters in the fingerprint. Frozen at 6 for
     * v1; documented as a constant so the payload-format spec and
     * the implementation share one source of truth.
     */
    public static readonly FINGERPRINT_LENGTH_HEX: number = 6;

    public static compute(rootKeyMaterial: Buffer): string
    {
        return Hasher.sha256(rootKeyMaterial).slice(0, this.FINGERPRINT_LENGTH_HEX);
    }
}
