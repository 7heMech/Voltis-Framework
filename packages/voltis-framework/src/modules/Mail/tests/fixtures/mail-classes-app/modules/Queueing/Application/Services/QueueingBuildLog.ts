import { RequestScope } from "@voltis/modules/Container/RequestScope/RequestScope";

/** One build of a queued mail class: which class, and the kind of scope it was built in. */
export type QueueingBuild = {
    readonly mailName: string;

    /** The channel of the scope the class was built in, or `null` when it was built in none. */
    readonly scopeChannel: string | null;

    /** Which `QueueingAttemptNote` the build was given, counted from 1 in the order they were made. */
    readonly attemptNoteNumber: number;
};

/**
 * Where the tree's queued mail classes record each time the container
 * builds one, so a case can see that a queued mail is built by the
 * delivery, in the delivery's own scope, and never where `queue()` is
 * called. A case empties it before it runs.
 */
export class QueueingBuildLog
{
    public static readonly builds: QueueingBuild[] = [];

    public static record(mailName: string, attemptNoteNumber: number): void
    {
        QueueingBuildLog.builds.push({
            mailName: mailName,
            scopeChannel: RequestScope.currentFrame()?.channel ?? null,
            attemptNoteNumber: attemptNoteNumber,
        });
    }

    public static clear(): void
    {
        QueueingBuildLog.builds.length = 0;
    }
}
