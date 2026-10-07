import type { EntityIdentityCarrier } from "@voltis/modules/Domain/Types/EntityIdentityCarrier";
import type { EntityKey } from "@voltis/modules/Domain/Types/EntityKey";

/**
 * How the framework assigns a database-generated id to an entity it
 * inserted, and clears it again when that insert is rolled back,
 * without the entity's class exposing a setter.
 *
 * `Entity` implements two methods keyed by these symbols. They are
 * `Symbol.for` keys deliberately: the framework bundle and a
 * dynamically-imported workspace copy must agree on one key, which is
 * also why `isCarriedBy` checks for the methods rather than using
 * `instanceof`. A symbol-keyed method cannot arrive in data, and
 * neither symbol is exported from `voltis/domain`, so only the
 * framework calls them.
 */
export class EntityIdentityProtocol
{
    /** Moves a pending identity to assigned, after a successful insert. */
    public static readonly ASSIGN: unique symbol = Symbol.for("voltis.framework.EntityIdentityProtocol.assign");

    /** Moves an identity back to pending, when its insert is undone. */
    public static readonly CLEAR: unique symbol = Symbol.for("voltis.framework.EntityIdentityProtocol.clear");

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
            && typeof Reflect.get(value, EntityIdentityProtocol.CLEAR) === "function";
    }

    /**
     * Assigns `id` to a carrier whose identity is pending. A numeric id
     * that is not a safe integer throws `InvalidEntityKeyError`.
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
}
