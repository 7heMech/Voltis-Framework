import { DomainEventNotReleasedError } from "@voltis/modules/Domain/Errors/DomainEventNotReleasedError";
import { DomainEventProtocol } from "@voltis/modules/Domain/Internal/DomainEventProtocol";
import type { EntityKey } from "@voltis/modules/Domain/Types/EntityKey";
import { DispatchableEvent } from "@voltis/modules/Events/DispatchableEvent";
import { readConstructorName } from "@voltis/modules/ExceptionHandling/readConstructorName";

/**
 * The base for domain events: something that happened in the domain,
 * which an aggregate records with `addDomainEvent()` as its change
 * raises it. Stamped, as every event is, with an id and the instant it
 * occurred.
 *
 * A domain event reaches its listeners only through the commit that
 * writes the aggregate that recorded it: once the commit's writes
 * stand — after the COMMIT of the transaction around it, inside one —
 * the commit releases the aggregate's events, oldest first, and gives
 * each the aggregate's id, which `getAggregateId()` reads. A rollback
 * puts them back on the aggregate for the next commit. `dispatch()`
 * refuses one.
 */
export abstract class DomainEvent extends DispatchableEvent
{
    public static override readonly displayName: string = "DomainEvent";

    protected static override readonly releasedByCommit: boolean = true;

    /**
     * The id each released event's aggregate had, held beside the event
     * rather than on it, so stamping an event the application froze
     * cannot throw. Weakly held: an entry goes with its event.
     */
    private static readonly aggregateIds: WeakMap<DomainEvent, EntityKey> = new WeakMap();

    /**
     * The id of the aggregate that recorded this event. Before the
     * commit that writes the aggregate has released the event, it
     * throws {@link DomainEventNotReleasedError}, naming the event.
     */
    public getAggregateId(): EntityKey
    {
        const aggregateId = DomainEvent.aggregateIds.get(this);

        if (aggregateId === undefined)
        {
            throw new DomainEventNotReleasedError(readConstructorName(this.constructor));
        }

        return aggregateId;
    }

    /**
     * Domain event protocol: stamps this event with the id of the
     * aggregate that recorded it, as its commit releases it. Called by
     * the framework only.
     */
    public [DomainEventProtocol.STAMP](aggregateId: EntityKey): void
    {
        DomainEvent.aggregateIds.set(this, aggregateId);
    }

    /**
     * Domain event protocol: clears the stamp when a rollback undoes the
     * release. Called by the framework only.
     */
    public [DomainEventProtocol.UNSTAMP](): void
    {
        DomainEvent.aggregateIds.delete(this);
    }
}
