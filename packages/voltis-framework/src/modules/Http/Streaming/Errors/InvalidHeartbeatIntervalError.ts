import { HttpStreamingError } from "#voltis/modules/Http/Streaming/Errors/HttpStreamingError";

/**
 * Thrown when an SSE heartbeat interval is present but malformed — either
 * `http.streaming.heartbeatIntervalMs` at boot (fail-loud, mirroring
 * `InvalidExpansionLimitError`) or a per-route `heartbeatIntervalMs`
 * option at `eventStream()` call time. A valid value is a whole number of
 * milliseconds `>= 0`; `0` disables heartbeats.
 */
export class InvalidHeartbeatIntervalError extends HttpStreamingError
{
    public static override readonly displayName: string = "InvalidHeartbeatIntervalError";

    public readonly code = "http-invalid-heartbeat-interval" as const;

    public constructor(source: string, offendingValue: unknown, options?: { cause?: unknown })
    {
        super(
            `${source} must be a whole number of milliseconds >= 0 (0 disables heartbeats) — but got ` +
            `${InvalidHeartbeatIntervalError.describeValue(offendingValue)}.`,
            options
        );
        this.name = "InvalidHeartbeatIntervalError";
    }

    private static describeValue(offendingValue: unknown): string
    {
        if (typeof offendingValue === "string")
        {
            return `'${offendingValue}'`;
        }

        return String(offendingValue);
    }
}
