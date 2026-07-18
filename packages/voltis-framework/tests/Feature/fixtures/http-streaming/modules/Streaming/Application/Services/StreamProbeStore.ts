/**
 * A per-key probe record of what a streaming route observed server-side.
 * Streaming behaviour that never reaches the wire (a producer that must NOT
 * run for HEAD, a `request.signal` abort observed after the client vanished, a
 * `Last-Event-ID` header read on reconnect) is invisible to a black-box HTTP
 * assertion — so routes record it here and a plain GET probe endpoint exposes
 * the snapshot as JSON for the test to assert on.
 */
export type StreamProbeRecord = {
    /** The route handler ran and armed the streaming body. */
    armed: boolean;
    /** The stream's producer callback actually started executing. */
    producerStarted: boolean;
    /** Messages of every `request.signal` abort reason the route observed. */
    abortReasonMessages: string[];
    /** Every `request.lastEventId()` value the route read, in arrival order. */
    lastEventIds: (string | null)[];
};

/**
 * Module-level static store keyed by a per-test unique probe key (tests pass a
 * fresh `crypto.randomUUID()`-based key per request), so records never bleed
 * between tests even though the ES module cache keeps this class alive across
 * boots within one test process.
 */
export class StreamProbeStore
{
    private static readonly records = new Map<string, StreamProbeRecord>();

    public static recordArmed(probeKey: string): void
    {
        StreamProbeStore.entry(probeKey).armed = true;
    }

    public static recordProducerStarted(probeKey: string): void
    {
        StreamProbeStore.entry(probeKey).producerStarted = true;
    }

    public static recordAbortReason(probeKey: string, reasonMessage: string): void
    {
        StreamProbeStore.entry(probeKey).abortReasonMessages.push(reasonMessage);
    }

    public static recordLastEventId(probeKey: string, lastEventId: string | null): void
    {
        StreamProbeStore.entry(probeKey).lastEventIds.push(lastEventId);
    }

    public static snapshot(probeKey: string): StreamProbeRecord
    {
        const record = StreamProbeStore.entry(probeKey);

        return {
            armed: record.armed,
            producerStarted: record.producerStarted,
            abortReasonMessages: [...record.abortReasonMessages],
            lastEventIds: [...record.lastEventIds],
        };
    }

    private static entry(probeKey: string): StreamProbeRecord
    {
        const existing = StreamProbeStore.records.get(probeKey);

        if (existing !== undefined)
        {
            return existing;
        }

        const fresh: StreamProbeRecord = {
            armed: false,
            producerStarted: false,
            abortReasonMessages: [],
            lastEventIds: [],
        };

        StreamProbeStore.records.set(probeKey, fresh);
        return fresh;
    }
}
