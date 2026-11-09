import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * A plain-integer pid file: the lock a detached process holds while it
 * runs, as `server.pid` and `queue.pid` are. Plain text by design, so
 * Unix tooling can run `kill $(cat <file>)`.
 *
 * A process that crashes or is killed leaves its file behind, so a pid
 * read from here never means anything alone: readers always check it
 * against process liveness.
 */
export class PidFile
{
    public static readonly displayName: string = "PidFile";

    public constructor(private readonly absolutePath: string) {}

    public get path(): string
    {
        return this.absolutePath;
    }

    /**
     * The recorded pid, or `null` when the file is missing or its
     * contents are not a plausible pid (non-numeric, non-positive, or
     * beyond safe-integer range). Read failures other than absence
     * rethrow — an unreadable lock must fail loud, not pass the guard.
     */
    public read(): number | null
    {
        let rawContents: string;

        try
        {
            rawContents = readFileSync(this.absolutePath, "utf-8");
        }
        catch (readError)
        {
            if ((readError as NodeJS.ErrnoException).code === "ENOENT")
            {
                return null;
            }

            throw readError;
        }

        const trimmedContents = rawContents.trim();

        if (/^\d+$/.test(trimmedContents) === false)
        {
            return null;
        }

        const pid = Number(trimmedContents);

        if (Number.isSafeInteger(pid) === false || pid <= 0)
        {
            return null;
        }

        return pid;
    }

    public write(pid: number): void
    {
        mkdirSync(dirname(this.absolutePath), { recursive: true });
        writeFileSync(this.absolutePath, `${pid}\n`, "utf-8");
    }

    /** Idempotent — removing an already-absent file is a no-op. */
    public remove(): void
    {
        rmSync(this.absolutePath, { force: true });
    }
}
