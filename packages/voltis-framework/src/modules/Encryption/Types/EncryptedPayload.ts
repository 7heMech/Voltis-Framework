import type { CbcHmacAlgorithm } from "#voltis/modules/Encryption/Types/CbcHmacAlgorithm";
import type { EncryptionAlgorithm } from "#voltis/modules/Encryption/Types/EncryptionAlgorithm";

/**
 * The typed in-memory representation of a Lockbox payload — what
 * `PayloadSerializer.decode` returns and `PayloadSerializer.encode`
 * accepts.
 *
 * Field-presence rules mirror the wire format:
 *
 *   - `tag`     present if and only if the algorithm is AEAD
 *               (`aes-*-gcm`, `chacha20-poly1305`). Byte length is
 *               the authoritative source for `authTagLength` on
 *               decrypt — never read the tag length from config.
 *   - `mac`     present if and only if the algorithm is `aes-256-cbc`
 *               (the legacy encrypt-then-MAC path).
 *   - `macAlg`  present if and only if `mac` is present. Names the
 *               HMAC algorithm used to compute `mac`; the CBC driver
 *               reads this on decrypt rather than consulting config.
 *   - `purpose` present if and only if the payload was produced via
 *               `Lockbox.forPurpose(purpose)`. Absent when the
 *               default purpose was used.
 *
 * Field names map to the wire envelope as follows: `macAlg` is
 * serialised as `mac_alg` (snake_case is the on-the-wire convention);
 * the camelCase rename happens in `PayloadSerializer`. All other
 * fields share the wire name 1:1.
 */
export type EncryptedPayload = {
    readonly v:       number;
    readonly alg:     EncryptionAlgorithm;
    readonly kid:     string;
    readonly iv:      Buffer;
    readonly data:    Buffer;
    readonly tag?:    Buffer;
    readonly mac?:    Buffer;
    readonly macAlg?: CbcHmacAlgorithm;
    readonly purpose?: string;
};
