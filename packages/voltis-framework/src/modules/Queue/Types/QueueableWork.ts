import type { JobPayloadValue } from "#voltis/modules/Job/Types/JobPayloadValue";
import type { QueuedWorkKind } from "#voltis/modules/Job/Types/QueuedWorkKind";
import type { ResolvedJobOptions } from "#voltis/modules/Queue/Types/ResolvedJobOptions";

/**
 * One piece of work the queue has checked and can queue: its class found,
 * its options merged and judged, its data encoded. An envelope is made
 * from it each time it is queued, so a scheduled job is checked once, at
 * boot, and queued many times.
 */
export type QueueableWork = {
    readonly kind: QueuedWorkKind;

    /**
     * The key a worker finds the class again by: a scanned class's key, or
     * the key one of the framework's own jobs is registered under.
     */
    readonly classKey: string;

    /** The class's name, for messages and logs. */
    readonly className: string;

    readonly encodedPayload: JobPayloadValue;
    readonly options: ResolvedJobOptions;
};
