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
 * stand: a commit takes, oldest first, as many as the aggregate held
 * when the commit was planned, so one recorded while it runs waits for
 * the next commit. A rollback that undoes the commit puts them back, in
 * front of any recorded since. `pullDomainEvents()` takes them out of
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
     * Domain event protocol: how many events this aggregate holds.
     * Called by the framework only.
     */
    public [DomainEventProtocol.COUNT](): number
    {
        return this.domainEvents.length;
    }

    /**
     * Domain event protocol: takes the oldest `count` events, oldest
     * first, or every one when it holds fewer, as a commit releases
     * them. Called by the framework only.
     */
    public [DomainEventProtocol.TAKE](count: number): readonly DomainEvent[]
    {
        const takenEvents = this.domainEvents.slice(0, count);
        this.domainEvents = this.domainEvents.slice(count);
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
