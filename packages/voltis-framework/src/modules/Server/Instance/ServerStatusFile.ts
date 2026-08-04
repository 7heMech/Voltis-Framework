import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join as joinPath } from "node:path";

/**
 * What the running server publishes about itself: identity, where it
 * is listening, live counters, and its own resolved shutdown budget —
 * the last so a bootless `server:stop` can derive a correct default
 * wait without any config access.
 */
export type ServerStatusSnapshot = {
    readonly pid: number;
    /** When the server bound, ISO 8601 UTC. */
    readonly startedAt: string;
    /** When this snapshot was written, ISO 8601 UTC — staleness signal for readers. */
    readonly heartbeatAt: string;
    readonly hostname: string;
    /** The BOUND port — the OS-assigned one when `app.port` is `0`. */
    readonly port: number;
    readonly url: string;
    readonly appName: string;
    readonly environment: string;
    /** Requests admitted since the server started (drain-refused 503s excluded). */
    readonly requestsServed: number;
    readonly activeRequests: number;
    /** The server's own `app.shutdown.timeoutMs` after resolution. */
    readonly resolvedShutdownTimeoutMs: number;
    /** What this process was started from (`process.argv[1]`). */
    readonly entry: string;
    /** Absolute paths of the configured file log transports. */
    readonly logFiles: readonly string[];
};

/**
 * The status/heartbeat file at `storage/framework/server.status.json`.
 * Written immediately after bind (which is also `server:start`'s
 * readiness signal), refreshed on the recorder's heartbeat, and
 * removed with the pid file on a settled shutdown.
 *
 * Writes are atomic (temp file + rename) so a reader can never observe
 * a torn snapshot; reads tolerate garbage by returning `null` — the
 * file is user-writable state, never trusted blindly.
 */
export class ServerStatusFile
{
    public static readonly displayName: string = "ServerStatusFile";

    private readonly absolutePath: string;

    public constructor(basePath: string)
    {
        this.absolutePath = joinPath(basePath, "storage", "framework", "server.status.json");
    }

    public get path(): string
    {
        return this.absolutePath;
    }

    public read(): ServerStatusSnapshot | null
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

        let parsedContents: unknown;

        try
        {
            parsedContents = JSON.parse(rawContents);
        }
        catch
        {
            // Not a diagnostic to surface: a torn or hand-mangled status
            // file is an expected input here, and `null` IS the reported
            // outcome — readers render "stats unavailable" from it.
            return null;
        }

        return ServerStatusFile.asSnapshot(parsedContents);
    }

    public write(snapshot: ServerStatusSnapshot): void
    {
        const temporaryPath = `${this.absolutePath}.tmp`;

        mkdirSync(dirname(this.absolutePath), { recursive: true });
        writeFileSync(temporaryPath, `${JSON.stringify(snapshot, null, 4)}\n`, "utf-8");
        renameSync(temporaryPath, this.absolutePath);
    }

    /** Idempotent — removing an already-absent file is a no-op. */
    public remove(): void
    {
        rmSync(this.absolutePath, { force: true });
    }

    /**
     * Structural validation of an untrusted parsed value — every field a
     * reader renders must exist with the right primitive type, or the
     * whole snapshot is rejected as `null`.
     */
    private static asSnapshot(candidate: unknown): ServerStatusSnapshot | null
    {
        if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate))
        {
            return null;
        }

        const record = candidate as Record<string, unknown>;

        const hasValidPid = typeof record["pid"] === "number"
            && Number.isSafeInteger(record["pid"])
            && (record["pid"] as number) > 0;

        const stringFields = ["startedAt", "heartbeatAt", "hostname", "url", "appName", "environment", "entry"];
        const numberFields = ["port", "requestsServed", "activeRequests", "resolvedShutdownTimeoutMs"];

        const hasValidStrings = stringFields.every(
            (fieldName) => typeof record[fieldName] === "string"
        );
        const hasValidNumbers = numberFields.every(
            (fieldName) => typeof record[fieldName] === "number" && Number.isFinite(record[fieldName] as number)
        );
        const hasValidLogFiles = Array.isArray(record["logFiles"])
            && (record["logFiles"] as unknown[]).every((entry) => typeof entry === "string");

        if (hasValidPid === false || hasValidStrings === false || hasValidNumbers === false || hasValidLogFiles === false)
        {
            return null;
        }

        return record as unknown as ServerStatusSnapshot;
    }
}
