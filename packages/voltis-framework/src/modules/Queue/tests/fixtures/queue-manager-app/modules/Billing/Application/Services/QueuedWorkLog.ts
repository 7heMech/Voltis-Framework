import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";
import { RequestScopeChannel } from "@voltis/modules/Container/RequestScope/RequestScopeFrame";
import type { JobContext } from "@voltis/modules/Job/JobContext";

/** One run of a fixture job or listener, as its code saw it. */
export type QueuedWorkRun = {
    readonly workName: string;

    /** The job's `this.payload`, or the event a listener was handed. */
    readonly received: unknown;

    /**
     * The `JobContext` of the frame the work ran in, which the queue
     * built from the work's envelope, or `null` when it ran in no job
     * frame.
     */
    readonly context: JobContext | null;
};

// The fixture's jobs and listener that run to completion record each run
// here, so a suite can see what the queue handed each one: its payload,
// and the context its envelope became. A suite empties it before each
// case.
export class QueuedWorkLog
{
    public static readonly runs: QueuedWorkRun[] = [];

    public static record(workName: string, received: unknown): void
    {
        const frame = RequestScope.currentFrame();

        QueuedWorkLog.runs.push({
            workName: workName,
            received: received,
            context: frame?.channel === RequestScopeChannel.JOB ? frame.channelContext as JobContext : null,
        });
    }

    public static clear(): void
    {
        QueuedWorkLog.runs.length = 0;
    }
}
