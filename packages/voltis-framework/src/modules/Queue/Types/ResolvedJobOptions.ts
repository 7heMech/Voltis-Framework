import type { BackoffPlainData } from "#voltis/modules/Job/Types/BackoffPlainData";
import type { LeaseLost } from "#voltis/modules/Job/Enums/LeaseLost";

/**
 * A job's options once the call, its class and `config/queue.ts` are merged
 * and checked: every one concrete, so nothing downstream meets an absent
 * value.
 */
export type ResolvedJobOptions = {
    readonly connection: string;
    readonly queue: string;
    readonly delayMs: number;
    readonly maxAttempts: number;

    /** `null` means no limit. */
    readonly timeoutMs: number | null;

    readonly backoff: BackoffPlainData;
    readonly onLeaseLost: LeaseLost;
    readonly runOnce: boolean;
};
