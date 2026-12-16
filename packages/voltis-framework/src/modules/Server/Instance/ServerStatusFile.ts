import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join as joinPath } from "node:path";

import { MAXIMUM_SHUTDOWN_TIMEOUT_MS } from "#voltis/modules/System/Config/ShutdownConfig";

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
    /** 
     * Requests served to completion since the server started — in-flight requests are `activeRequests`, and 
     * drain-refused 503s are never counted.
     */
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
 * removed with the pid file when the HTTP server stops, at the end of
 * the shutdown's drain step.
 *
 * Writes are atomic (temp file + rename) so a reader can never observe
 * a torn snapshot; reads tolerate garbage by returning `null` — the
 * file is user-writable state, never trusted blindly. Its bytes are
 * decoded with a fatal UTF-8 decoder, so bytes that are not UTF-8 read
 * as `null` rather than as text with replacement characters in it (a
 * leading byte order mark is dropped).
 */
export class ServerStatusFile
{
    public static readonly displayName: string = "ServerStatusFile";

    private static readonly UTF8_DECODER: TextDecoder = new TextDecoder("utf-8", { fatal: true });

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
            rawContents = ServerStatusFile.UTF8_DECODER.decode(rawBytes);
        }
        catch
        {
            // Bytes that are not UTF-8 are as expected here as torn JSON:
            // `null` IS the reported outcome, as it is for garbage below.
            return null;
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
     * Validation of an untrusted parsed value — every field a reader
     * renders must exist with the right primitive type AND sit inside
     * its honest domain, or the whole snapshot is rejected as `null`.
     * Readers ACT on these numbers (`server:stop` derives its wait
     * budget from `resolvedShutdownTimeoutMs` and gates SIGKILL on the
     * snapshot), so `typeof` alone is not enough: a negative or
     * beyond-safe-integer value that passed here would become a hung
     * stop or an instant escalation downstream. This validator is the
     * single trust boundary — readers rely on its bounds and add none
     * of their own.
     *
     * The numeric bounds mirror what the writer can produce: a pid is
     * positive, a bound TCP port is 1–65535, counters are non-negative,
     * and the shutdown budget is what `ShutdownConfigResolver` enforces
     * at boot — [1, MAXIMUM_SHUTDOWN_TIMEOUT_MS]. The returned object
     * is rebuilt field-by-field so keys outside the contract never
     * reach readers.
     */
    private static asSnapshot(candidate: unknown): ServerStatusSnapshot | null
    {
        if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate))
        {
            return null;
        }

        const record = candidate as Record<string, unknown>;

        const hasValidPid = ServerStatusFile.isIntegerWithin(record["pid"], 1, Number.MAX_SAFE_INTEGER);
        const hasValidPort = ServerStatusFile.isIntegerWithin(record["port"], 1, 65_535);
        const hasValidCounters =
            ServerStatusFile.isIntegerWithin(record["requestsServed"], 0, Number.MAX_SAFE_INTEGER)
            && ServerStatusFile.isIntegerWithin(record["activeRequests"], 0, Number.MAX_SAFE_INTEGER);
        const hasValidShutdownBudget = ServerStatusFile.isIntegerWithin(
            record["resolvedShutdownTimeoutMs"],
            1,
            MAXIMUM_SHUTDOWN_TIMEOUT_MS
        );

        const stringFields = ["startedAt", "heartbeatAt", "hostname", "url", "appName", "environment", "entry"];
        const hasValidStrings = stringFields.every(
            (fieldName) => typeof record[fieldName] === "string"
        );
        const hasValidLogFiles = Array.isArray(record["logFiles"])
            && (record["logFiles"] as unknown[]).every((entry) => typeof entry === "string");

        if (
            hasValidPid === false
            || hasValidPort === false
            || hasValidCounters === false
            || hasValidShutdownBudget === false
            || hasValidStrings === false
            || hasValidLogFiles === false
        )
        {
            return null;
        }

        return {
            pid: record["pid"] as number,
            startedAt: record["startedAt"] as string,
            heartbeatAt: record["heartbeatAt"] as string,
            hostname: record["hostname"] as string,
            port: record["port"] as number,
            url: record["url"] as string,
            appName: record["appName"] as string,
            environment: record["environment"] as string,
            requestsServed: record["requestsServed"] as number,
            activeRequests: record["activeRequests"] as number,
            resolvedShutdownTimeoutMs: record["resolvedShutdownTimeoutMs"] as number,
            entry: record["entry"] as string,
            logFiles: [...(record["logFiles"] as string[])],
        };
    }

    /** True when the value is a safe integer inside [minimum, maximum] — the shared numeric-domain gate. */
    private static isIntegerWithin(value: unknown, minimum: number, maximum: number): boolean
    {
        return typeof value === "number"
            && Number.isSafeInteger(value)
            && value >= minimum
            && value <= maximum;
    }
}
