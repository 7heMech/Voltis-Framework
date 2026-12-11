import type { Duration } from "#voltis/modules/DateTime/Duration";
import type { Backoff } from "#voltis/modules/Job/Backoff";
import type { LeaseLost } from "#voltis/modules/Job/Enums/LeaseLost";

/**
 * The queue options a class declares as statics: a job class, or a
 * queued listener, which declares the options a delivery to it takes. A
 * static a class does not declare is left to `config/queue.ts`. Each
 * admits `undefined`, so a listener's statics can be read into it one by
 * one.
 */
export type DeclaredQueueOptions = {
    readonly queue?: string | undefined;
    readonly connection?: string | undefined;
    readonly maxAttempts?: number | undefined;
    readonly timeout?: Duration | null | undefined;
    readonly backoff?: Backoff | undefined;
    readonly delay?: Duration | undefined;
    readonly onLeaseLost?: LeaseLost | undefined;
    readonly runOnce?: boolean | undefined;
};
