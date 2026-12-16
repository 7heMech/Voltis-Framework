import type { Instant } from "voltis/datetime";

import type { WrittenLogRecord } from "#voltis/modules/Logging/LogRecord";

export type RotationDecision = {
    readonly shouldRotate: boolean;
    /**
     * Absolute path the current log file should be renamed to before a fresh
     * file is opened. Strategies that do not need to keep the rotated file on
     * disk (rare) may set this to `null` to indicate "delete current and
     * reopen" — none of the built-in strategies do this today.
     */
    readonly archivePath: string | null;
};

export type RotationContext = {
    readonly absolutePath: string;
    readonly bytesWrittenSinceOpen: number;
    readonly openTimestamp: Instant;
    readonly currentTimestamp: Instant;
};

/**
 * Encapsulates the policy used by {@link RotatingFileTransport} to decide when
 * to roll over the active log file and how to name the archived copy.
 *
 * Implementations are expected to be cheap — `decide` runs once per write,
 * and once more before each rotation, under the rotation lock, with the
 * live file as it is then, so the transport rotates only a file that still
 * needs it. A decision must therefore follow from its arguments alone: the
 * same record and context always give the same decision.
 */
export interface RotationStrategy
{
    decide(record: WrittenLogRecord, context: RotationContext): RotationDecision;

    /**
     * Optional hook called after a successful rotation so strategies can prune
     * old archives, vacuum stale state, etc. Default implementations may
     * leave this as a no-op.
     */
    afterRotation(context: RotationContext): Promise<void>;
}
