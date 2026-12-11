import type { Duration } from "#voltis/modules/DateTime/Duration";
import type { Backoff } from "#voltis/modules/Job/Backoff";
import type { LeaseLost } from "#voltis/modules/Job/Enums/LeaseLost";

/**
 * What one `queue()` call can say about its job. Each takes precedence over
 * what the job class declares, which takes precedence over `config/queue.ts`.
 */
export type QueueOptions = {
    /** The queue the job goes on. */
    readonly queue?: string;

    /** The queue connection the job goes on: a name from `config/queue.ts`. */
    readonly connection?: string;

    /** How long it waits before its first attempt. */
    readonly delay?: Duration;

    /** How long one attempt may run. `null` means no limit. */
    readonly timeout?: Duration | null;

    /** How long it waits between attempts. */
    readonly backoff?: Backoff;

    /** How many attempts it gets. */
    readonly maxAttempts?: number;

    /**
     * What happens when its worker's lease lapses, leaving its outcome
     * unknown.
     */
    readonly onLeaseLost?: LeaseLost;
};
