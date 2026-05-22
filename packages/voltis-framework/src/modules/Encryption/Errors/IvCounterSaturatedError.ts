import { EncryptionError } from "@voltis/modules/Encryption/Errors/EncryptionError";

/**
 * Thrown by `IvGenerator.next` when the per-process counter has
 * reached its maximum value (2^64 - 1) and producing another IV
 * would wrap around to a value already used in this process.
 *
 * **This should be unreachable in any realistic process lifetime.**
 * At one billion encryptions per second the counter takes roughly
 * 580 years to saturate — orders of magnitude longer than any
 * process will live. The guard exists for total correctness so a
 * wraparound never silently produces a colliding IV (which would
 * catastrophically break AES-GCM / ChaCha20-Poly1305 nonce
 * uniqueness — see `IvGenerator`'s JSDoc).
 *
 * If you see this error in production, something is genuinely wrong:
 * either the process has been running far longer than possible, or
 * something is calling `IvGenerator.next` in an unbounded loop.
 * Restart the process to reset the random prefix and counter.
 *
 */
export class IvCounterSaturatedError extends EncryptionError
{
    public static override readonly displayName: string = "IvCounterSaturatedError";

    public override readonly code = "encryption-iv-counter-saturated" as const;

    public constructor(options?: { cause?: unknown })
    {
        super(
            `IvGenerator counter has saturated at 2^64 calls. ` +
            `This should be impossible in any realistic process lifetime — restart the process ` +
            `to reset the prefix and counter. If you see this error, please investigate; it ` +
            `indicates either an extremely long-running process or a bug in IV consumption.`,
            options
        );
        this.name = "IvCounterSaturatedError";
    }
}
