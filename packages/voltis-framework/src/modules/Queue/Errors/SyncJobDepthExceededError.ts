import { QueueError } from "#voltis/modules/Queue/Errors/QueueError";

/**
 * Thrown when jobs on a sync connection, each queueing the next, nest past
 * the deepest a chain may go. Such a chain is almost always a cycle. Because
 * every `await` resets the call stack, a cycle never overflows it, and because
 * each job runs in a clean async context, the event dispatcher's own depth
 * limit cannot see one that passes through a listener. Without this limit it
 * would hang the request, or the process.
 *
 * The message names the most recent jobs in the chain, oldest first, so the
 * cycle reads straight off it.
 */
export class SyncJobDepthExceededError extends QueueError
{
    public static override readonly displayName: string = "SyncJobDepthExceededError";

    public override readonly code = "queue-sync-job-depth-exceeded" as const;

    /** The deepest a chain of nested sync jobs may go. */
    public readonly maximumDepth: number;

    /** The most recent jobs in the chain, oldest first, by class name. */
    public readonly recentJobNames: readonly string[];

    public constructor(maximumDepth: number, recentJobNames: readonly string[], options?: { cause?: unknown })
    {
        super(
            `A chain of jobs on a sync connection, each queueing the next, passed ${maximumDepth} levels, which is ` +
            `almost always a cycle. The most recent jobs, oldest first: ${recentJobNames.join(" → ")}. Break the ` +
            "cycle. A worker has no such limit, since each job it runs was queued, not called.",
            options
        );
        this.name = "SyncJobDepthExceededError";
        this.maximumDepth = maximumDepth;
        this.recentJobNames = recentJobNames;
    }
}
