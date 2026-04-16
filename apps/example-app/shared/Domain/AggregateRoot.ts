import { Entity } from '@shared/Domain/Entity';
import type { DomainEvent } from '@shared/Domain/DomainEvent';

export abstract class AggregateRoot<IdType> extends Entity<IdType>
{
    private domainEvents: DomainEvent[] = [];

    protected addDomainEvent(event: DomainEvent): void
    {
        this.domainEvents.push(event);
    }

    public pullDomainEvents(): DomainEvent[]
    {
        const events = [...this.domainEvents];
        this.domainEvents = [];
        return events;
    }

    // TODO: domain event dispatching — after Repository.save() completes, the repository
    // (or a unit of work) should call pullDomainEvents() and dispatch each event.
    // This wiring belongs in the infrastructure layer once the event dispatcher is built.
}
