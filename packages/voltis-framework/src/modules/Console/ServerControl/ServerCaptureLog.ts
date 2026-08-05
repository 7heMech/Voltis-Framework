import { mkdirSync, openSync, readFileSync, statSync } from "node:fs";
import { dirname, join as joinPath } from "node:path";

/**
 * The detached child's raw stdio destination:
 * `storage/logs/server-console.log`. Structured logs flow to the file
 * transports — this file exists for the output that CANNOT go through
 * the logger: pre-config boot fatals (config and env errors crash
 * before file logging exists), the post-logger-close shutdown lines,
 * and stray direct writes. Healthy runs leave it near-empty.
 * Append-only — rotation is deliberately out of scope for now.
 */
export class ServerCaptureLog
{
    public static readonly displayName: string = "ServerCaptureLog";

    private readonly absolutePath: string;

    public constructor(basePath: string)
    {
        this.absolutePath = joinPath(basePath, "storage", "logs", "server-console.log");
    }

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
     * previous run's accumulation.
     */
    public sizeNow(): number
    {
        try
        {
            return statSync(this.absolutePath).size;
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
