import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join as joinPath } from "node:path";

/**
 * The instance lock: a plain-integer pid file at
 * `storage/framework/server.pid`, written after a successful bind and
 * removed when the HTTP server stops, at the end of the shutdown's
 * drain step. Plain text by design — Unix tooling expects
 * `kill $(cat server.pid)` to work.
 *
 * A force exit, a SIGKILL or a crash before the drain completes leaves
 * the file behind; readers therefore
 * never trust it alone — a pid from here is always cross-checked
 * against process liveness before it means anything.
 */
export class ServerPidFile
{
    public static readonly displayName: string = "ServerPidFile";

    private readonly absolutePath: string;

    public constructor(basePath: string)
    {
        this.absolutePath = joinPath(basePath, "storage", "framework", "server.pid");
    }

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
