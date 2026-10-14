import { EntityIdentityProtocol } from "@voltis/modules/Domain/Internal/EntityIdentityProtocol";
import { StructuralEquality } from "@voltis/modules/Domain/Internal/StructuralEquality";
import type { EntityIdentityCarrier } from "@voltis/modules/Domain/Types/EntityIdentityCarrier";
import type { EntityKey } from "@voltis/modules/Domain/Types/EntityKey";
import type { IdentityAssignment } from "@voltis/modules/Domain/Types/IdentityAssignment";

/**
 * The one place the Database module reaches into the Domain module's
 * internals: value equality, which decides whether a column changed,
 * and the identity protocol, which assigns a database-generated id to
 * an inserted entity and returns it to pending when the insert is
 * undone. Every ORM class goes through here, so the coupling stays one
 * file wide.
 */
export class DomainBridge
{
    public static readonly displayName: string = "DomainBridge";

    /**
     * Whether two column values are equal by value, as value objects and
     * the datetime primitives define it.
     */
    public static valuesEqual(left: unknown, right: unknown): boolean
    {
        return StructuralEquality.equals(left, right);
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
}
