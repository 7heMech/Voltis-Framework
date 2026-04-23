export abstract class DomainEvent
{
    public readonly occurredAt: Date;

    public constructor()
    {
        this.occurredAt = new Date();
    }

    // TODO: eventName, aggregate id, metadata support
}
