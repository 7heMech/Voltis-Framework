/** What `stream()` takes; every field is validated to its honest domain at the call. */
export type StreamOptions = {
    /** Rows per server round trip; a positive safe integer. Omitted ≡ 500. */
    readonly batchSize?: number;

    /**
     * The idle watchdog's window in milliseconds — a positive safe
     * integer up to the timer ceiling, or `null` for off. Omitted ≡
     * `database.streaming.idleTimeoutMs`.
     */
    readonly idleTimeoutMs?: number | null;
};
