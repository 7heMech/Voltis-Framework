import type { EntityIdentityCarrier } from "#voltis/modules/Domain/Types/EntityIdentityCarrier";
import type { EntityKey } from "#voltis/modules/Domain/Types/EntityKey";
import type { IdentityAssignment } from "#voltis/modules/Domain/Types/IdentityAssignment";

/**
 * How the framework reads an entity's identity, assigns a
 * database-generated id to an entity it inserted, and clears it again
 * when that insert is rolled back, without the entity's class exposing
 * a setter, and without calling `getId()`, which a subclass may
 * override.
 *
 * `Entity` implements three methods keyed by these symbols. They are
 * `Symbol.for` keys deliberately: the framework bundle and a
 * dynamically-imported workspace copy must agree on one key, which is
 * also why `isCarriedBy` checks for the methods rather than using
 * `instanceof`. A symbol-keyed method cannot arrive in data, and none
 * of the three symbols is exported from `voltis/domain`: they are the
 * framework's to call.
 */
export class EntityIdentityProtocol
{
    /** Moves a pending identity to assigned, after a successful insert. */
    public static readonly ASSIGN: unique symbol = Symbol.for("voltis.framework.EntityIdentityProtocol.assign");

    /** Moves an identity back to pending, when its insert is undone. */
    public static readonly CLEAR: unique symbol = Symbol.for("voltis.framework.EntityIdentityProtocol.clear");

    /** Reads where an identity stands: assigned, with its id, or pending. */
    public static readonly READ: unique symbol = Symbol.for("voltis.framework.EntityIdentityProtocol.read");

    /**
     * Whether `value` implements the protocol: an `Entity` from any
     * bundle copy.
     */
    public static isCarriedBy(value: unknown): value is EntityIdentityCarrier
    {
        if (typeof value !== "object" || value === null)
        {
            return false;
        }

        return typeof Reflect.get(value, EntityIdentityProtocol.ASSIGN) === "function"
            && typeof Reflect.get(value, EntityIdentityProtocol.CLEAR) === "function"
            && typeof Reflect.get(value, EntityIdentityProtocol.READ) === "function";
    }

    /**
     * Assigns `id` to a carrier whose identity is pending. An id
     * `Identity.of()` refuses, a numeric one that is not a safe integer
     * or a string holding a lone surrogate, throws
     * `InvalidEntityKeyError`.
     */
    public static assign(carrier: EntityIdentityCarrier, id: EntityKey): void
    {
        carrier[EntityIdentityProtocol.ASSIGN](id);
    }

    /** Returns a carrier's identity to pending. */
    public static clear(carrier: EntityIdentityCarrier): void
    {
        carrier[EntityIdentityProtocol.CLEAR]();
    }

    /** Where a carrier's identity stands. */
    public static read(carrier: EntityIdentityCarrier): IdentityAssignment<EntityKey>
    {
        return carrier[EntityIdentityProtocol.READ]();
    }
}
