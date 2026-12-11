import { join as joinPath } from "node:path";

import { QueueInstanceFileGuard } from "#voltis/modules/Queue/Supervisor/QueueInstanceFileGuard";
import { PidFile } from "#voltis/modules/Server/Instance/PidFile";

/**
 * The queue supervisor's instance lock: its pid, at
 * `storage/framework/queue.pid`, written when the supervisor starts and
 * removed when it has stopped its workers. A supervisor that was killed or
 * crashed leaves it behind, which is how `queue:status` tells an unclean
 * exit from a clean one.
 */
export class QueuePidFile extends PidFile
{
    public static override readonly displayName: string = "QueuePidFile";

    public constructor(basePath: string)
    {
        super(joinPath(basePath, "storage", "framework", "queue.pid"));
    }

    /**
     * The pid the lock names, or `null` when there is no lock or what it
     * holds is not a plausible pid. Something other than a regular file at
     * its path, such as a directory, and a lock the filesystem refuses to
     * read, throw {@link QueueInstanceFileError} naming the path, never a
     * bare filesystem error.
     */
    public override read(): number | null
    {
        // Judged before the read: a named pipe at the path would block it.
        QueueInstanceFileGuard.assertFileOrNothingAt(this.path, "lock");

        try
        {
            return super.read();
        }
        catch (readError)
        {
            throw QueueInstanceFileGuard.readFailureAt(this.path, "lock", readError);
        }
    }

    /**
     * Throws {@link QueueInstanceFileError} when something other than a
     * regular file, such as a directory, is at the lock's path, where a
     * supervisor could not write its lock.
     */
    public assertPathHoldsAFileOrNothing(): void
    {
        QueueInstanceFileGuard.assertFileOrNothingAt(this.path, "lock");
    }
}
