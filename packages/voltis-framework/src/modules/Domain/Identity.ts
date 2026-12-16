import { InvalidEntityKeyError } from "#voltis/modules/Domain/Errors/InvalidEntityKeyError";
import type { EntityKey } from "#voltis/modules/Domain/Types/EntityKey";
import type { IdentityAssignment } from "#voltis/modules/Domain/Types/IdentityAssignment";

/**
 * An entity's identity as the entity is created: known now, or pending
 * until the database assigns it.
 *
 *     Identity.of(id)      // reconstituting, or an id the app supplies
 *     Identity.pending()   // a one-column key the database fills, assigned at the first commit
 *     Identity.uuid()      // a new UUIDv7, for a uuid-keyed table
 *
 * Immutable: when a pending id is assigned, the entity holds a new
 * `Identity` rather than a changed one.
 */
export class Identity<IdType extends EntityKey>
{
    public readonly assignment: IdentityAssignment<IdType>;

    private constructor(assignment: IdentityAssignment<IdType>)
    {
        this.assignment = assignment;
    }

    /**
     * An identity whose id is known now. A numeric id must be a safe
     * integer, and a string id well-formed UTF-16, with no lone
     * surrogate; else {@link InvalidEntityKeyError}.
     */
    public static of<IdType extends EntityKey>(id: IdType): Identity<IdType>
    {
        if (typeof id === "number" && Number.isSafeInteger(id) === false)
        {
            throw new InvalidEntityKeyError("unsafe-integer");
        }

        if (typeof id === "string" && id.isWellFormed() === false)
        {
            throw new InvalidEntityKeyError("lone-surrogate");
        }

        return new Identity<IdType>({ state: "assigned", id });
    }

    /**
     * An identity the database assigns when the entity is first
     * committed, for a one-column key the database fills: generated, or
     * given a default, read as a number or a string.
     */
    public static pending<IdType extends EntityKey>(): Identity<IdType>
    {
        return new Identity<IdType>({ state: "pending" });
    }

    /**
     * A new UUIDv7, so an entity on a uuid-keyed table is complete from
     * the moment it is created. Version 7 ids sort by creation time,
     * which keeps a primary-key index compact.
     */
    public static uuid(): Identity<string>
    {
        return new Identity<string>({ state: "assigned", id: Bun.randomUUIDv7() });
    }

    public isAssigned(): boolean
    {
        return this.assignment.state === "assigned";
    }
}
