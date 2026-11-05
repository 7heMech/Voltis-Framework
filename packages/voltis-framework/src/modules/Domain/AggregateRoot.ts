import type { DomainEvent } from "@voltis/modules/Domain/DomainEvent";
import { Entity } from "@voltis/modules/Domain/Entity";
import { DomainEventProtocol } from "@voltis/modules/Domain/Internal/DomainEventProtocol";
import type { EntityKey } from "@voltis/modules/Domain/Types/EntityKey";

/**
 * The entity at the root of an aggregate: the one object outside code
 * holds a reference to. The aggregate's other entities, its parts (an
 * order's lines), are reached only through it and extend `Entity`.
 *
 * The aggregate records the domain events its changes raise, and holds
 * them until the commit that writes it releases them, once its writes
 * stand: a commit takes the events the aggregate held when the commit
 * was planned, those it still holds, so one recorded while it runs
 * waits for the next commit, and one pulled meanwhile is never
 * released. A rollback that undoes the commit puts them back, in front
 * of any recorded since. `pullDomainEvents()` takes them out of
 * release.
 */
export abstract class AggregateRoot<IdType extends EntityKey> extends Entity<IdType>
{
    private domainEvents: DomainEvent[] = [];

    /** Records an event this aggregate's change raised. */
    protected addDomainEvent(event: DomainEvent): void
    {
        this.domainEvents.push(event);
    }

    /**
     * Returns the recorded events, oldest first, and clears them, so no
     * commit releases them: the events reach no listener. Reading what
     * an aggregate recorded in a domain unit test is what it is for.
     */
    public pullDomainEvents(): DomainEvent[]
    {
        const pulledEvents = this.domainEvents;
        this.domainEvents = [];
        return pulledEvents;
    }

    /**
     * Domain event protocol: a copy of the events this aggregate holds,
     * oldest first, as a commit captures them when it is planned. Called
     * by the framework only.
     */
    public [DomainEventProtocol.HELD](): readonly DomainEvent[]
    {
        return [...this.domainEvents];
    }

    /**
     * Domain event protocol: takes those of `events` this aggregate
     * still holds, matched by identity, in the order it holds them, as
     * a commit releases them; every other event stays. An event recorded
     * twice is taken as often as `events` names it. Called by the
     * framework only.
     */
    public [DomainEventProtocol.TAKE](events: readonly DomainEvent[]): readonly DomainEvent[]
    {
        const eventsLeftToTake = [...events];
        const takenEvents: DomainEvent[] = [];
        const keptEvents: DomainEvent[] = [];

        for (const heldEvent of this.domainEvents)
        {
            const takePosition = eventsLeftToTake.indexOf(heldEvent);

            if (takePosition === -1)
            {
                keptEvents.push(heldEvent);
                continue;
            }

            eventsLeftToTake.splice(takePosition, 1);
            takenEvents.push(heldEvent);
        }

        this.domainEvents = keptEvents;
        return takenEvents;
    }

    /**
     * Domain event protocol: puts events a commit took back in front of
     * any recorded since, when a rollback undoes that commit. Called by
     * the framework only.
     */
    public [DomainEventProtocol.RESTORE](events: readonly DomainEvent[]): void
    {
        this.domainEvents = [...events, ...this.domainEvents];
    }
}
