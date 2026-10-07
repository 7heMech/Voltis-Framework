import { Clock } from "@voltis/modules/DateTime/Clock";
import type { Instant } from "@voltis/modules/DateTime/Instant";

/**
 * The base for domain events: something that happened in the domain,
 * stamped with the instant it occurred.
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
