import { Context, Controller, HttpResponse, bindController } from "#voltis/modules/Http/main";
import { DrainProbeStore } from "../../Application/Services/DrainProbeStore";

/**
 * Drives the graceful-drain feature suite. Each action puts one shape of live
 * traffic on the wire for a shutdown to drain:
 *
 *   - `health` — an instant buffered response, used to prove the app serves
 *     before the drain and to probe the draining guard afterwards.
 *   - `slow` — a slow-but-finite request that must still receive its complete
 *     response when shutdown begins mid-flight.
 *   - `liveEvents` — an open server-sent event stream, which never ends on its
 *     own and therefore has to be ended proactively by the drain.
 *
 * Server-side observations a black-box assertion cannot see are recorded in
 * {@link DrainProbeStore} under the `key` query parameter.
 */
export class DrainControllerDefinition extends Controller
{
    // Applied when no (or a malformed) `ms` query value is supplied.
    private static readonly DEFAULT_HOLD_MS: number = 250;

    // Ceiling on the caller-supplied hold, so a mistyped `ms` can never park a
    // handler long enough to hold the test suite open.
    private static readonly MAXIMUM_HOLD_MS: number = 2_000;

    // How long the event-stream producer stays quiet before giving up on its
    // own. The drain ends the stream long before this; the bound exists so an
    // unended stream fails the test loudly instead of hanging the runner.
    private static readonly EVENT_STREAM_IDLE_LIMIT_MS: number = 5_000;

    public health(context: Context): HttpResponse
    {
        return context.response.json({ ok: true });
    }

    public async slow(context: Context): Promise<HttpResponse>
    {
        const probeKey = this.probeKey(context);
        DrainProbeStore.recordHandlerEntered(probeKey);

        context.request.signal.addEventListener("abort", () =>
        {
            DrainProbeStore.recordAbortReason(probeKey, this.describeReason(context.request.signal.reason));
        }, { once: true });

        // A plain sleep, deliberately NOT abort-aware: the contract under test
        // is that a finite in-flight request finishes and answers its client,
        // so this handler must not shortcut when the drain begins.
        await Bun.sleep(this.holdMilliseconds(context));

        DrainProbeStore.recordHandlerCompleted(probeKey);

        return context.response.json({ completed: true, key: probeKey });
    }

    public liveEvents(context: Context): HttpResponse
    {
        const probeKey = this.probeKey(context);
        DrainProbeStore.recordHandlerEntered(probeKey);

        // Heartbeats are disabled per-route so the only comment frame a client
        // can receive is the one the shutdown itself writes.
        return context.response.eventStream(async (stream) =>
        {
            stream.signal.addEventListener("abort", () =>
            {
                DrainProbeStore.recordAbortReason(probeKey, this.describeReason(stream.signal.reason));
            }, { once: true });

            await stream.send("open", { event: "state", id: "live-1" });
            await this.waitForAbortOrTimeout(stream.signal, DrainControllerDefinition.EVENT_STREAM_IDLE_LIMIT_MS);

            stream.close();
        }, { heartbeatIntervalMs: 0 });
    }

    private probeKey(context: Context): string
    {
        const value = context.request.query.get("key");

        return typeof value === "string" && value.length > 0 ? value : "unkeyed";
    }

    private holdMilliseconds(context: Context): number
    {
        const value = context.request.query.get("ms");
        const parsed = typeof value === "string" ? Number.parseInt(value, 10) : Number.NaN;

        if (Number.isSafeInteger(parsed) === false || parsed < 0)
        {
            return DrainControllerDefinition.DEFAULT_HOLD_MS;
        }

        return Math.min(parsed, DrainControllerDefinition.MAXIMUM_HOLD_MS);
    }

    private describeReason(reason: unknown): string
    {
        return reason instanceof Error ? reason.message : String(reason);
    }

    // Resolve when the signal aborts or the bounded timeout elapses —
    // whichever comes first. The timer is always cleared so a finished route
    // never leaves a pending timeout pinning the event loop.
    private waitForAbortOrTimeout(signal: AbortSignal, timeoutMs: number): Promise<void>
    {
        return new Promise<void>((resolve) =>
        {
            if (signal.aborted === true)
            {
                resolve();
                return;
            }

            const timer = setTimeout(() =>
            {
                resolve();
            }, timeoutMs);

            signal.addEventListener("abort", () =>
            {
                clearTimeout(timer);
                resolve();
            }, { once: true });
        });
    }
}

export const DrainController = bindController(DrainControllerDefinition);
