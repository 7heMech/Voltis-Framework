import type { QueuedJobEnvelope } from "@voltis/modules/Queue/Types/QueuedJobEnvelope";

/**
 * What the queue needs from a place jobs can go. It deals in envelopes, which
 * hold data only, and has no SQL in it, so another store can implement it.
 */
export interface QueueDriver
{
    /**
     * The database connection a push can join a transaction on, or `null`
     * when a push can join none, so it waits for every transaction around it.
     */
    readonly transactionConnection: string | null;

    /**
     * Takes one job. A driver that runs jobs itself resolves once the job has
     * run.
     */
    push(envelope: QueuedJobEnvelope): Promise<void>;
}
