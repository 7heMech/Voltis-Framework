/**
 * A per-key record of what a route observed server-side while the application
 * was draining for shutdown. The drain's most important observations —
 * "the handler was genuinely mid-flight when shutdown began", "the request
 * finished on its own rather than being terminated at the deadline", "the
 * signal aborted with the server-shutdown reason rather than a client
 * disconnect" — are invisible to a black-box HTTP assertion, and by the time a
 * drain has concluded there is no listener left to expose them over.
 *
 * So the feature test reads this store in-process: it imports the same module
 * the booted fixture app loads (same absolute path, one ES module instance),
 * which keeps the observations readable after the server is gone.
 */
export type DrainProbeRecord = {
    /** The route handler began executing. */
    handlerEntered: boolean;
    /** The handler ran to completion and produced its response. */
    handlerCompleted: boolean;
    /** Messages of every abort reason the request's signal carried, in order. */
    abortReasonMessages: string[];
};

/**
 * Module-level static store keyed by a per-request unique probe key (tests pass
 * a fresh `crypto.randomUUID()`-based key), so records never bleed between
 * tests even though the ES module cache keeps this class alive across the
 * several boots one test process performs.
 */
export class DrainProbeStore
{
    private static readonly records = new Map<string, DrainProbeRecord>();

    public static recordHandlerEntered(probeKey: string): void
    {
        DrainProbeStore.entry(probeKey).handlerEntered = true;
    }

    public static recordHandlerCompleted(probeKey: string): void
    {
        DrainProbeStore.entry(probeKey).handlerCompleted = true;
    }

    public static recordAbortReason(probeKey: string, reasonMessage: string): void
    {
        DrainProbeStore.entry(probeKey).abortReasonMessages.push(reasonMessage);
    }

    public static snapshot(probeKey: string): DrainProbeRecord
    {
        const record = DrainProbeStore.entry(probeKey);

        return {
            handlerEntered: record.handlerEntered,
            handlerCompleted: record.handlerCompleted,
            abortReasonMessages: [...record.abortReasonMessages],
        };
    }

    private static entry(probeKey: string): DrainProbeRecord
    {
        const existing = DrainProbeStore.records.get(probeKey);

        if (existing !== undefined)
        {
            return existing;
        }

        const fresh: DrainProbeRecord = {
            handlerEntered: false,
            handlerCompleted: false,
            abortReasonMessages: [],
        };

        DrainProbeStore.records.set(probeKey, fresh);

        return fresh;
    }
}
