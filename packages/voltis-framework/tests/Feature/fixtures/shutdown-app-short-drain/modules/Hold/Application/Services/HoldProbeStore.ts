/**
 * A per-key record of what the never-finishing route observed while the drain
 * gave up on it. The decisive observation — that the request's signal was
 * aborted with the SERVER-SHUTDOWN reason at the drain deadline, rather than
 * with a client-disconnect or heartbeat-failure reason — is only readable
 * server-side, and by then the listener is gone.
 *
 * So the feature test reads this store in-process: it imports the same module
 * the booted fixture app loads (same absolute path, one ES module instance).
 */
export type HoldProbeRecord = {
    /** The route handler began executing. */
    handlerEntered: boolean;
    /** The handler ran to completion — only after the test releases its hold. */
    handlerCompleted: boolean;
    /** Messages of every abort reason the request's signal carried, in order. */
    abortReasonMessages: string[];
};

/**
 * Module-level static store keyed by a per-request unique probe key, so records
 * never bleed between tests even though the ES module cache keeps this class
 * alive across every boot in one test process.
 */
export class HoldProbeStore
{
    private static readonly records = new Map<string, HoldProbeRecord>();

    public static recordHandlerEntered(probeKey: string): void
    {
        HoldProbeStore.entry(probeKey).handlerEntered = true;
    }

    public static recordHandlerCompleted(probeKey: string): void
    {
        HoldProbeStore.entry(probeKey).handlerCompleted = true;
    }

    public static recordAbortReason(probeKey: string, reasonMessage: string): void
    {
        HoldProbeStore.entry(probeKey).abortReasonMessages.push(reasonMessage);
    }

    public static snapshot(probeKey: string): HoldProbeRecord
    {
        const record = HoldProbeStore.entry(probeKey);

        return {
            handlerEntered: record.handlerEntered,
            handlerCompleted: record.handlerCompleted,
            abortReasonMessages: [...record.abortReasonMessages],
        };
    }

    private static entry(probeKey: string): HoldProbeRecord
    {
        const existing = HoldProbeStore.records.get(probeKey);

        if (existing !== undefined)
        {
            return existing;
        }

        const fresh: HoldProbeRecord = {
            handlerEntered: false,
            handlerCompleted: false,
            abortReasonMessages: [],
        };

        HoldProbeStore.records.set(probeKey, fresh);

        return fresh;
    }
}
