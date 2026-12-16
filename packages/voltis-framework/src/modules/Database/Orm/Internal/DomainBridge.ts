import type { DomainEvent } from "#voltis/modules/Domain/DomainEvent";
import { DomainEventProtocol } from "#voltis/modules/Domain/Internal/DomainEventProtocol";
import { EntityIdentityProtocol } from "#voltis/modules/Domain/Internal/EntityIdentityProtocol";
import { EntityOwnership } from "#voltis/modules/Domain/Internal/EntityOwnership";
import { StructuralEquality } from "#voltis/modules/Domain/Internal/StructuralEquality";
import type { EntityClaim } from "#voltis/modules/Domain/Internal/EntityOwnership";
import type { DomainEventHolder } from "#voltis/modules/Domain/Types/DomainEventHolder";
import type { EntityIdentityCarrier } from "#voltis/modules/Domain/Types/EntityIdentityCarrier";
import type { EntityKey } from "#voltis/modules/Domain/Types/EntityKey";
import type { IdentityAssignment } from "#voltis/modules/Domain/Types/IdentityAssignment";

/**
 * The one place the Database module reaches into the Domain module's
 * internals: value equality, which decides whether a column changed;
 * the identity protocol, which assigns a database-generated id to an
 * inserted entity and returns it to pending when the insert is undone;
 * the domain event protocol, through which a commit takes the events an
 * aggregate holds and stamps them with its id, and a rollback puts them
 * back; and the ownership seam, through which an entity constructed
 * inside a request becomes that request's own. Every ORM class goes through
 * here, so the coupling stays one file wide.
 */
export class DomainBridge
{
    public static readonly displayName: string = "DomainBridge";

    /**
     * Binds how an entity is claimed by the request it is constructed
     * in: the unit-of-work engine's claim, bound with the engine and
     * reset with it.
     */
    public static bindEntityOwnership(claim: EntityClaim): void
    {
        EntityOwnership.bind(claim);
    }

    public static resetEntityOwnership(): void
    {
        EntityOwnership.reset();
    }

    /**
     * Whether two column values are equal by value: a value object or a
     * datetime primitive by its own `equals()`, a document, an array or
     * bytes by content, and a `Date` by its class and the time it holds.
     * A snapshot holds a copy of each date, never the date itself, so a
     * date edited in place no longer equals its copy, nor does one
     * replaced by a date of another time or class, while one replaced by
     * a date of the same class and time does.
     */
    public static valuesEqual(left: unknown, right: unknown): boolean
    {
        return StructuralEquality.equalsComparingDatesByTime(left, right);
    }

    /**
     * Whether `value` is an entity the framework can assign an id to: an
     * `Entity` from any bundle copy.
     */
    public static carriesIdentityProtocol(value: unknown): value is EntityIdentityCarrier
    {
        return EntityIdentityProtocol.isCarriedBy(value);
    }

    /** Assigns a database-generated id to an entity whose identity is pending. */
    public static assignIdentity(entity: EntityIdentityCarrier, id: EntityKey): void
    {
        EntityIdentityProtocol.assign(entity, id);
    }

    /**
     * Returns an entity's identity to pending, when the insert that
     * assigned it is undone.
     */
    public static clearIdentity(entity: EntityIdentityCarrier): void
    {
        EntityIdentityProtocol.clear(entity);
    }

    /** Where an entity's identity stands: assigned, with its id, or pending. */
    public static identityOf(entity: EntityIdentityCarrier): IdentityAssignment<EntityKey>
    {
        return EntityIdentityProtocol.read(entity);
    }

    /**
     * Whether `value` holds domain events: an `AggregateRoot` from any
     * bundle copy.
     */
    public static holdsDomainEvents(value: unknown): value is DomainEventHolder & EntityIdentityCarrier
    {
        return DomainEventProtocol.isHeldBy(value) && EntityIdentityProtocol.isCarriedBy(value);
    }

    /** The domain events an aggregate holds now, oldest first, as a copy. */
    public static heldDomainEvents(holder: DomainEventHolder): readonly DomainEvent[]
    {
        return DomainEventProtocol.held(holder);
    }

    /**
     * Takes those of `events` an aggregate still holds, matched by
     * identity, in the order it holds them; the rest stay.
     */
    public static takeDomainEvents(holder: DomainEventHolder, events: readonly DomainEvent[]): readonly DomainEvent[]
    {
        return DomainEventProtocol.take(holder, events);
    }

    /** Puts taken domain events back in front of the events an aggregate holds. */
    public static restoreDomainEvents(holder: DomainEventHolder, events: readonly DomainEvent[]): void
    {
        DomainEventProtocol.restore(holder, events);
    }

    /** Stamps a domain event with the id of the aggregate that recorded it. */
    public static stampDomainEvent(event: DomainEvent, aggregateId: EntityKey): void
    {
        DomainEventProtocol.stamp(event, aggregateId);
    }

    /** Clears a domain event's stamp, when the release that stamped it is undone. */
    public static unstampDomainEvent(event: DomainEvent): void
    {
        DomainEventProtocol.unstamp(event);
    }
}
