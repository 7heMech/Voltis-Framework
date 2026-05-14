import { Clock, type Instant } from 'voltis/datetime';

export abstract class DomainEvent
{
    public readonly occurredAt: Instant;

    public constructor()
    {
        this.occurredAt = Clock.now();
    }

    // TODO: eventName, aggregate id, metadata support
}
