/** The settings a builder reads at call time — the config values it consults beside its per-call options. */
export type QueryBuilderSettings = {
    /** `database.streaming.idleTimeoutMs` — the idle watchdog's default window for `stream()`; `null` is off. */
    readonly streamIdleTimeoutMs: number | null;

    /** `database.logging.slowQueryMs` — a stream reports its whole open span against this, as a statement reports its own; `null` is off. */
    readonly slowQueryThresholdMs: number | null;
};
