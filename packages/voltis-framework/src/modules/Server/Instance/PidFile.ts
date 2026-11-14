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

    private static readonly UTF8_DECODER: TextDecoder = new TextDecoder("utf-8", { fatal: true });

    public constructor(private readonly absolutePath: string) {}

    public get path(): string
    {
        return this.absolutePath;
    }

    /**
     * The recorded pid, or `null` when the file is missing or its
     * contents are not a plausible pid (bytes that are not valid UTF-8,
     * non-numeric, non-positive, or beyond safe-integer range). Read
     * failures other than absence rethrow — an unreadable lock must fail
     * loud, not pass the guard.
     */
    public read(): number | null
    {
        let rawBytes: Buffer;

        try
        {
            rawBytes = readFileSync(this.absolutePath);
        }
        catch (readError)
        {
            if ((readError as NodeJS.ErrnoException).code === "ENOENT")
            {
                return null;
            }

            throw readError;
        }

        let rawContents: string;

        try
        {
            rawContents = PidFile.UTF8_DECODER.decode(rawBytes);
        }
        catch
        {
            // Bytes that are not UTF-8 hold no pid a writer recorded, and
            // `null` is the reported outcome for implausible contents.
            return null;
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

    /**
     * Records `pid`, creating the file's directory. Anything but a positive
     * safe integer is refused with a `RangeError` before the file is
     * touched: no process has such a pid, and `kill` reads 0 and negative
     * pids as process groups.
     */
    public write(pid: number): void
    {
        if (Number.isSafeInteger(pid) === false || pid <= 0)
        {
            throw new RangeError(
                `A pid file records a process id, a whole number from 1 to ${Number.MAX_SAFE_INTEGER}, got ${pid}.`
            );
        }

        mkdirSync(dirname(this.absolutePath), { recursive: true });
        writeFileSync(this.absolutePath, `${pid}\n`, "utf-8");
    }

    /** Idempotent — removing an already-absent file is a no-op. */
    public remove(): void
    {
        rmSync(this.absolutePath, { force: true });
    }
}
