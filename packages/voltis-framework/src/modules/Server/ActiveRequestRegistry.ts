import type { RequestAbortBroker } from "@voltis/modules/Http/RequestAbortBroker";
import type { StreamedResponseBody } from "@voltis/modules/Http/Streaming/StreamedResponseBody";

/**
 * The server's ledger of in-flight requests, keyed by each request's
 * {@link RequestAbortBroker}. The fetch closure tracks every request at
 * entry; untracking is wired to the broker's release — the one point every
 * request reaches exactly once at its terminal state (buffered return,
 * stream close, cancel, failure) — so the ledger can never leak a finished
 * request or drop a live one.
 *
 * The graceful-shutdown drain is the sole consumer:
 *
 *   - `endEventStreamsForShutdown()` at drain START — server-sent event
 *     streams never end on their own (their idle timeout is disabled), so
 *     Bun's graceful `server.stop()` would wait on them forever. They are
 *     closed proactively; `EventSource` clients auto-reconnect.
 *   - `endAllForShutdown()` at the drain DEADLINE — remaining finite
 *     streams are terminated by their engines, and requests still inside
 *     the kernel/handler have their signals aborted so handlers unwind.
 *     Ending requests on the framework's side first is what lets their
 *     clients still be answered — a drain-killed buffered request unwinds
 *     to a 503, a terminated stream ends as an error — before the drain's
 *     last resort, Bun's forced `stop(true)`, closes whatever is still
 *     open.
 */
export class ActiveRequestRegistry
{
    public static readonly displayName: string = "ActiveRequestRegistry";

    // Value = the streaming engine once the response armed one, or null
    // while the request is mid-handle / answered with a buffered body.
    private readonly entries: Map<RequestAbortBroker, StreamedResponseBody | null> = new Map();

    /**
     * Track a request at fetch entry and arm its untracking: the broker's
     * release — its terminal invariant — deletes the entry.
     */
    public track(broker: RequestAbortBroker): void
    {
        if (this.entries.has(broker) === true)
        {
            return;
        }

        this.entries.set(broker, null);

        broker.onRelease(() =>
        {
            this.entries.delete(broker);
        });
    }

    /**
     * Attach the streaming engine to a tracked request once its response
     * armed one. A broker already released (the stream reached a terminal
     * state before dispatch returned) is simply no longer tracked — the
     * marking is skipped rather than resurrecting the entry.
     */
    public markStreaming(broker: RequestAbortBroker, engine: StreamedResponseBody): void
    {
        if (this.entries.has(broker) === false)
        {
            return;
        }

        this.entries.set(broker, engine);
    }

    /**
     * Proactively end every open server-sent event stream for shutdown.
     * Returns the number of streams ended. Iterates over a snapshot —
     * each ending releases its broker, which mutates the ledger.
     */
    public endEventStreamsForShutdown(): number
    {
        let endedCount = 0;

        for (const engine of [...this.entries.values()])
        {
            if (engine !== null && engine.isEventStream === true)
            {
                engine.endForServerShutdown();
                endedCount++;
            }
        }

        return endedCount;
    }

    /**
     * Terminate everything still in flight at the drain deadline: streaming
     * responses end through their engines (finite streams as detectable
     * truncation), and requests without one have their signals aborted so
     * the handler unwinds and the kernel's quiet shutdown suppression
     * answers. Returns the number of requests acted on.
     */
    public endAllForShutdown(): number
    {
        let endedCount = 0;

        for (const [broker, engine] of [...this.entries.entries()])
        {
            if (engine !== null)
            {
                engine.endForServerShutdown();
            }
            else
            {
                broker.abortForServerShutdown();
            }

            endedCount++;
        }

        return endedCount;
    }

    /**
     * Drop every entry — the final sweep after the drain concludes, so a
     * request that never reached its terminal state (a handler ignoring
     * its aborted signal) cannot pin its broker in memory.
     */
    public clear(): void
    {
        this.entries.clear();
    }

    public get size(): number
    {
        return this.entries.size;
    }
}
