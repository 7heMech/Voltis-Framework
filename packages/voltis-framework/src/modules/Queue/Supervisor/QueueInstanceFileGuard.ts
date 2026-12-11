import type { Stats } from "node:fs";
import { statSync } from "node:fs";

import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { QueueInstanceFileError } from "#voltis/modules/Queue/Errors/QueueInstanceFileError";
import type { QueueInstanceFile } from "#voltis/modules/Queue/Types/QueueInstanceFileProblem";

/**
 * Checks the path of one of the queue supervisor's instance files before
 * it is read or a supervisor is started: nothing there, or a regular file,
 * is all a queue command or a supervisor can use. A directory there fails
 * a read with a bare `EISDIR` that names no path, and a named pipe would
 * block the read until something wrote to it, so anything else, and a
 * path the filesystem refuses to look at, is refused with a
 * {@link QueueInstanceFileError} naming the path and what to remove.
 */
export class QueueInstanceFileGuard
{
    public static readonly displayName: string = "QueueInstanceFileGuard";

    /**
     * Throws {@link QueueInstanceFileError} unless the path holds a regular
     * file, or nothing at all. A symbolic link is judged by what it points
     * at, as a read follows it.
     */
    public static assertFileOrNothingAt(absolutePath: string, file: QueueInstanceFile): void
    {
        let entry: Stats;

        try
        {
            entry = statSync(absolutePath);
        }
        catch (statError)
        {
            if ((statError as NodeJS.ErrnoException).code === "ENOENT")
            {
                return;
            }

            throw QueueInstanceFileGuard.readFailureAt(absolutePath, file, statError);
        }

        if (entry.isFile())
        {
            return;
        }

        throw new QueueInstanceFileError(file, absolutePath, {
            problem: "not-a-file",
            found: QueueInstanceFileGuard.describeEntry(entry),
        });
    }

    /** The error for a read of the path that failed for a reason other than its absence. */
    public static readFailureAt(absolutePath: string, file: QueueInstanceFile, readError: unknown): QueueInstanceFileError
    {
        return new QueueInstanceFileError(
            file,
            absolutePath,
            { problem: "unreadable", reason: ThrownValueDescriber.messageOf(readError) },
            { cause: readError }
        );
    }

    private static describeEntry(entry: Stats): string
    {
        if (entry.isDirectory())
        {
            return "a directory";
        }

        if (entry.isFIFO())
        {
            return "a named pipe";
        }

        if (entry.isSocket())
        {
            return "a socket";
        }

        if (entry.isCharacterDevice() || entry.isBlockDevice())
        {
            return "a device";
        }

        return "an entry that is not a regular file";
    }
}
