import { Clock } from "@voltis/modules/DateTime/Clock";
import type { Instant } from "@voltis/modules/DateTime/Instant";
import { EventProtocol } from "@voltis/modules/Events/EventProtocol";
// Loaded for what loading it does: it registers the system clock as the
// one `Clock.now()` reads until an app binds its own, so an event made
// before any app boots — in a unit test — is stamped with the real time,
// as `voltis/datetime`'s entry point stamps it.
import "@voltis/modules/DateTime/SystemClock";

/**
 * The root of every event: something that happened, which listeners
 * may react to. Application code extends a branch of it, through the
 * app's own base classes, never this class directly.
 *
 * Every event is stamped, as it is created, with a unique `eventId`
 * (a UUIDv7) and the instant it occurred, read from `Clock` — the
 * clock an app binds, a frozen one in a test, or the system clock
 * before either.
 *
 * Imports nothing but DateTime and the brand keys, so the domain layer
 * may extend it and stay pure.
 */
export abstract class DispatchableEvent
{
    public static readonly displayName: string = "DispatchableEvent";

    public static readonly [EventProtocol.EVENT_BRAND]: true = true;

    /**
     * Whether events of this class reach listeners only through the
     * commit that releases them, rather than through `dispatch()`. A
     * branch released by commits overrides it; the Events module reads
     * it, by name, through `EventProtocol`.
     */
    protected static readonly releasedByCommit: boolean = false;

    /**
     * Whether events of this class are the framework's own, which only
     * the framework module that owns them dispatches. The framework's
     * branch overrides it; the Events module reads it, by name, through
     * `EventProtocol`, and refuses such an event on every path
     * application code has to an event's listeners.
     */
    protected static readonly dispatchedByFramework: boolean = false;

    public readonly eventId: string;

    /**
     * The instant the event was created, which is when the thing it
     * records happened: not when it was dispatched, nor when a
     * listener ran. An event delivered once a commit stands was
     * created before it was delivered, sometimes well before.
     */
    public readonly occurredAt: Instant;

    public constructor()
    {
        this.eventId = Bun.randomUUIDv7();
        this.occurredAt = Clock.now();
    }
}
