export abstract class Entity<IdType>
{
    public constructor(protected readonly id: IdType) {}

    public getId(): IdType
    {
        return this.id;
    }

    public equals(other: Entity<IdType>): boolean
    {
        return this.id === other.id;
    }

    // TODO: static create() — for new instances, fires domain events via AggregateRoot
    // TODO: static reconstitute() — rehydrates from storage without firing domain events
}
