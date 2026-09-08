/** `stream()`'s options after validation and defaulting — what a target's lease and the stream itself read. */
export type ResolvedStreamOptions = {
    readonly batchSize: number;

    /** The idle watchdog's window; `null` is off. */
    readonly idleTimeoutMs: number | null;
};
