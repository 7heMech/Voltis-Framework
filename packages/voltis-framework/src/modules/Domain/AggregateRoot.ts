import type { DomainEvent } from "@voltis/modules/Domain/DomainEvent";
import { Entity } from "@voltis/modules/Domain/Entity";
import type { EntityKey } from "@voltis/modules/Domain/Types/EntityKey";

/**
 * The entity at the root of an aggregate: the one object outside code
 * holds a reference to. The aggregate's other entities, its parts (an
 * order's lines), are reached only through it and extend `Entity`.
 *
 * The aggregate records the domain events its changes raise, and they
 * stay on it until something pulls them.
 */
export abstract class AggregateRoot<IdType extends EntityKey> extends Entity<IdType>
{
    private domainEvents: DomainEvent[] = [];

    /** Records an event this aggregate's change raised. */
    protected addDomainEvent(event: DomainEvent): void
    {
        this.domainEvents.push(event);
    }

    /** Returns the recorded events, oldest first, and clears them. */
    public pullDomainEvents(): DomainEvent[]
    {
        const pulledEvents = this.domainEvents;
        this.domainEvents = [];
        return pulledEvents;
    }

    // TODO: dispatch pulled events after the aggregate's changes commit, once the Events module lands.
}
