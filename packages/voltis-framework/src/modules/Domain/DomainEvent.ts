import { Clock } from "@voltis/modules/DateTime/Clock";
import type { Instant } from "@voltis/modules/DateTime/Instant";
// Loaded for what loading it does: it registers the system clock as the
// one `Clock.now()` reads until an app binds its own, so an event made
// before any app boots — in a domain unit test — is stamped with the real
// time, as `voltis/datetime`'s entry point stamps it.
import "@voltis/modules/DateTime/SystemClock";

/**
 * The base for domain events: something that happened in the domain,
 * stamped with the instant it occurred, read from `Clock` — the clock an
 * app binds, a frozen one in a test, or the system clock before either.
 */
export abstract class DomainEvent
{
    public readonly occurredAt: Instant;

    public constructor()
    {
        this.occurredAt = Clock.now();
    }

    // TODO: eventName, aggregate id, metadata support — with the Events module.
}
