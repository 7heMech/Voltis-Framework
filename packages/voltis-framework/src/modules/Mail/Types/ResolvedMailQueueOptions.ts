import type { QueueOptions } from "@voltis/modules/Queue/Types/QueueOptions";

/** A queued mail's options, merged and judged: what the queue is told, and which delivery job carries the mail. */
export type ResolvedMailQueueOptions = {
    /** Whether the mail gets one attempt, so is carried by the job that never runs twice. */
    readonly runsOnce: boolean;

    readonly queueOptions: QueueOptions;
};
