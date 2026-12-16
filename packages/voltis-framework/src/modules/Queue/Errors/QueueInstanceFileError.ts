import { QueueError } from "#voltis/modules/Queue/Errors/QueueError";
import type { QueueInstanceFile, QueueInstanceFileProblem } from "#voltis/modules/Queue/Types/QueueInstanceFileProblem";

/**
 * One of the queue supervisor's instance files, its lock (`queue.pid`) or
 * its status file (`queue.status.json`), cannot be used: something other
 * than a regular file, such as a directory, is at its path, or the
 * filesystem refuses to read it. Neither tells whether a supervisor or its
 * workers are running, so `queue:status`, `queue:stop` and `queue:restart`,
 * which read both files before they signal anything, stop with this error,
 * and `queue:start` refuses to start a supervisor that could not write the
 * files. A running supervisor whose status file becomes unwritable logs
 * this error, and keeps running.
 */
export class QueueInstanceFileError extends QueueError
{
    public static override readonly displayName: string = "QueueInstanceFileError";

    public override readonly code = "queue-instance-file-unusable" as const;

    public readonly file: QueueInstanceFile;

    /** The absolute path of the file that cannot be used. */
    public readonly path: string;

    public readonly problem: QueueInstanceFileProblem;

    public constructor(
        file: QueueInstanceFile,
        path: string,
        problem: QueueInstanceFileProblem,
        options?: { cause?: unknown }
    )
    {
        super(QueueInstanceFileError.messageFor(file, path, problem), options);
        this.name = "QueueInstanceFileError";
        this.file = file;
        this.path = path;
        this.problem = problem;
    }

    private static messageFor(file: QueueInstanceFile, path: string, problem: QueueInstanceFileProblem): string
    {
        const fileLabel = file === "lock" ? "lock" : "status file";

        switch (problem.problem)
        {
            case "not-a-file":
                return `The queue supervisor's ${fileLabel} cannot be used: '${path}' holds ${problem.found} where the ` +
                    `${fileLabel} should be, so queue:status, queue:stop, queue:restart and queue:start cannot read ` +
                    `it, and a queue supervisor cannot write it. Remove what is at '${path}', then run the command ` +
                    `again: a queue supervisor writes its ${fileLabel} itself when it starts.`;
            case "unreadable":
                return `The queue supervisor's ${fileLabel} at '${path}' cannot be read: ${problem.reason}. Check ` +
                    "that this user can read the file and the directories above it, then run the command again.";
        }
    }
}
