import { mkdirSync, openSync, readFileSync, statSync } from "node:fs";
import { dirname } from "node:path";

/**
 * Where a detached process's raw stdout and stderr go, as
 * `server-console.log` and `queue-console.log` do: a file opened for
 * appending and handed to the child as its stdio, which the commands
 * that start it tail when a start fails. Append-only — rotation is
 * deliberately out of scope for now.
 */
export class CaptureLog
{
    public static readonly displayName: string = "CaptureLog";

    public constructor(private readonly absolutePath: string) {}

    public get path(): string
    {
        return this.absolutePath;
    }

    /**
     * Open for appending and return the fd. The caller owns closing it
     * once the child is spawned — the child holds its own duplicate.
     */
    public openForAppend(): number
    {
        mkdirSync(dirname(this.absolutePath), { recursive: true });

        return openSync(this.absolutePath, "a", 0o644);
    }

    /**
     * The current size in bytes — captured before a spawn so failure
     * output can be tailed from this launch attempt only, never from a
     * previous run's accumulation. 0 when there is no file yet, and when
     * something other than a regular file, such as a directory, is at the
     * path: it holds no earlier output to skip, and opening it for the
     * child's output then fails before any spawn.
     */
    public sizeNow(): number
    {
        try
        {
            const entry = statSync(this.absolutePath);

            return entry.isFile() ? entry.size : 0;
        }
        catch (statError)
        {
            if ((statError as NodeJS.ErrnoException).code === "ENOENT")
            {
                return 0;
            }

            throw statError;
        }
    }

    /**
     * The last lines written at or after `byteOffset` (a prior
     * {@link sizeNow} reading), for failure diagnostics. Empty string
     * when the file does not exist or nothing was written since.
     */
    public tailFrom(byteOffset: number, maxLines: number = 40): string
    {
        let rawContents: Buffer;

        try
        {
            rawContents = readFileSync(this.absolutePath);
        }
        catch (readError)
        {
            if ((readError as NodeJS.ErrnoException).code === "ENOENT")
            {
                return "";
            }

            throw readError;
        }

        const newContents = rawContents.subarray(Math.min(byteOffset, rawContents.length)).toString("utf-8");

        // A trailing newline TERMINATES the final line rather than opening
        // an empty new one — dropped before slicing so maxLines counts
        // visible lines, never a split artefact. Interior blank lines are
        // real output and still count.
        const visibleLines = newContents.endsWith("\n")
            ? newContents.slice(0, -1).split("\n")
            : newContents.split("\n");

        return visibleLines.slice(Math.max(0, visibleLines.length - maxLines)).join("\n").trimEnd();
    }
}
