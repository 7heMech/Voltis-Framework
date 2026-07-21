/**
 * The optional `streaming` block of `config/http.ts` — read as
 * `http.streaming.*`. This is a type home, NOT a new config file or
 * namespace: it nests under the already-required `config/http.ts` exactly
 * as the `cookies` block does, so streaming support introduces no new
 * required boot file. Surfaced on the public `HttpConfigShape` as the
 * optional `streaming` key; reachable in userland as
 * `HttpConfigShape['streaming']`.
 */
export type HttpStreamingConfigShape = {
    /**
     * Interval between SSE heartbeat comment frames, in milliseconds.
     * Heartbeats keep proxy idle timeouts from killing quiet streams AND
     * detect dead connections — a failed heartbeat write aborts the
     * request's `signal`. `0` disables heartbeats. Default 15000 (below
     * Nginx's 60-second default `proxy_read_timeout`). A present but
     * malformed value (negative / non-integer) fails the boot with
     * `InvalidHeartbeatIntervalError`; per-route overrides are available
     * via `eventStream()`'s `heartbeatIntervalMs` option.
     */
    readonly heartbeatIntervalMs?: number;
};

/**
 * The fully-resolved streaming settings threaded from the merged config
 * into `HttpServer` → `Context` → each `HttpResponse` — every value
 * concrete, defaults already applied.
 */
export type ResolvedStreamingConfig = {
    readonly heartbeatIntervalMs: number;
};

/**
 * Default SSE heartbeat interval — deliberately well below Nginx's
 * 60-second default `proxy_read_timeout` so a quiet event stream survives
 * an unconfigured reverse proxy out of the box.
 */
export const DEFAULT_HEARTBEAT_INTERVAL_MS: number = 15000;
