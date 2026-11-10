import { Clock } from "@voltis/modules/DateTime/Clock";
import { Duration } from "@voltis/modules/DateTime/Duration";
import type { QueueableWork } from "@voltis/modules/Queue/Types/QueueableWork";
import type { QueuedJobEnvelope } from "@voltis/modules/Queue/Types/QueuedJobEnvelope";

/**
 * Makes the envelope a driver stores or runs, from work the queue has
 * checked. Each envelope is a queueing of its own: a new id, and its times
 * read from the framework clock as it is made.
 */
export class JobEnvelopeFactory
{
    public static readonly displayName: string = "JobEnvelopeFactory";

    public static envelopeFor(work: QueueableWork): QueuedJobEnvelope
    {
        const createdAt = Clock.now();

        return {
            id: Bun.randomUUIDv7(),
            queue: work.options.queue,
            kind: work.kind,
            job: work.classKey,
            payload: work.encodedPayload,
            attempts: 0,
            maxAttempts: work.options.maxAttempts,
            timeoutMs: work.options.timeoutMs,
            backoff: work.options.backoff,
            onLeaseLost: work.options.onLeaseLost,
            runOnce: work.options.runOnce,
            availableAt: createdAt.plus(Duration.ofMilliseconds(work.options.delayMs)),
            createdAt: createdAt,
        };
    }
}
