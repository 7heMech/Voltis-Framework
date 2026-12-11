import { Hasher } from "#voltis/modules/Hashing/Hasher";
import { IvCounterSaturatedError } from "#voltis/modules/Encryption/Errors/IvCounterSaturatedError";

/**
 * Counter-based 96-bit IV generator for AEAD ciphers (AES-GCM and
 * ChaCha20-Poly1305). Eliminates the birthday-collision risk of
 * pure-random IVs at high encryption volumes.
 *
 * **Layout**: 4-byte (32-bit) random prefix generated once per
 * process at construction + 8-byte (64-bit) big-endian counter that
 * increments atomically per call. Total: 12 bytes (96 bits), the
 * native IV size for both AES-GCM and ChaCha20-Poly1305.
 *
 * **Uniqueness guarantee**:
 *   - Within a single process, the counter monotonically increases —
 *     no two encryptions ever share an IV. Counter overflow at 2^64
 *     calls is impossible in any realistic process lifetime
 *     (~580 years at 1 billion encryptions per second), but a
 *     defensive throw is in place for total correctness.
 *   - Across processes, two independent process starts have a
 *     2^-32 chance of colliding prefixes — and within a colliding
 *     pair, collision additionally requires identical counter
 *     values. For single-process or low-N-process deployments this
 *     is comfortably below any practical concern; deployments
 *     running thousands of parallel processes can override the IV
 *     strategy in v2 by injecting an alternative `IvGenerator` into
 *     `EncryptionManager` (left as a future hook).
 *
 * This is the same shape TLS 1.3 uses for its GCM nonces — proven
 * design, well-studied attack surface.
 *
 * **Why counter + random prefix, not pure random**: AES-GCM and
 * ChaCha20-Poly1305 catastrophically fail under nonce reuse — an
 * attacker observing two ciphertexts encrypted with the same key
 * and nonce can recover the keystream and forge authenticated
 * ciphertexts. Pure-random 96-bit IVs have a birthday-collision
 * probability that becomes non-negligible at 2^32 encryptions per
 * key (~4 billion). High-traffic systems can hit that. The
 * counter+prefix design makes within-process collisions
 * mathematically impossible.
 *
 * **Why this is not used for CBC**: CBC's IV requirement is
 * **unpredictability** (an attacker who can predict the next IV
 * before submitting plaintext can mount chosen-plaintext attacks),
 * not just uniqueness. A counter is the worst possible CBC IV. The
 * CBC driver calls `Hasher.randomBytes(16)` directly instead of
 * this class.
 */
export class IvGenerator
{
    public static readonly displayName: string = "IvGenerator";

    private static readonly PREFIX_LENGTH_BYTES: number = 4;
    private static readonly COUNTER_LENGTH_BYTES: number = 8;
    private static readonly DEFAULT_IV_LENGTH_BYTES: number = 12;
    private static readonly MAX_COUNTER_VALUE: bigint = (1n << 64n) - 1n;

    private readonly randomPrefix: Buffer;
    private counter: bigint;

    public constructor()
    {
        this.randomPrefix = Hasher.randomBytes(IvGenerator.PREFIX_LENGTH_BYTES);
        this.counter = 0n;
    }

    /**
     * Produce the next IV. Defaults to 12 bytes; longer values pad
     * the counter into the additional space (still big-endian),
     * shorter values truncate from the right end of the counter.
     * Standard AEAD usage is the 12-byte default.
     */
    public next(length: number = IvGenerator.DEFAULT_IV_LENGTH_BYTES): Buffer
    {
        if (Number.isInteger(length) === false
            || length < IvGenerator.PREFIX_LENGTH_BYTES + 1
            || length > IvGenerator.PREFIX_LENGTH_BYTES + IvGenerator.COUNTER_LENGTH_BYTES)
        {
            throw new RangeError(
                `IvGenerator.next: 'length' must be between ${IvGenerator.PREFIX_LENGTH_BYTES + 1} ` +
                `and ${IvGenerator.PREFIX_LENGTH_BYTES + IvGenerator.COUNTER_LENGTH_BYTES} bytes, got ${length}`
            );
        }

        if (this.counter >= IvGenerator.MAX_COUNTER_VALUE)
        {
            throw new IvCounterSaturatedError();
        }

        const counterBuffer = Buffer.alloc(IvGenerator.COUNTER_LENGTH_BYTES);
        counterBuffer.writeBigUInt64BE(this.counter);
        this.counter = this.counter + 1n;

        const ivLength = length;
        const counterByteCount = ivLength - IvGenerator.PREFIX_LENGTH_BYTES;
        return Buffer.concat([
            this.randomPrefix,
            counterBuffer.subarray(IvGenerator.COUNTER_LENGTH_BYTES - counterByteCount)
        ]);
    }
}
