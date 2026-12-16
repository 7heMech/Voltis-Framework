import { EntityIdentityNotAssignedError } from "#voltis/modules/Domain/Errors/EntityIdentityNotAssignedError";
import { Identity } from "#voltis/modules/Domain/Identity";
import { EntityIdentityProtocol } from "#voltis/modules/Domain/Internal/EntityIdentityProtocol";
import { EntityOwnership } from "#voltis/modules/Domain/Internal/EntityOwnership";
import type { EntityKey } from "#voltis/modules/Domain/Types/EntityKey";
import type { IdentityAssignment } from "#voltis/modules/Domain/Types/IdentityAssignment";
import { readConstructorName } from "#voltis/modules/ExceptionHandling/readConstructorName";

/**
 * The base for entities: domain objects identified by an id rather than
 * by their values.
 *
 *     export class Customer extends Entity<number>
 *     {
 *         private constructor(identity: Identity<number>, private email: EmailAddress)
 *         {
 *             super(identity);
 *         }
 *
 *         public static register(email: EmailAddress): Customer
 *         {
 *             return new Customer(Identity.pending(), email);   // the database assigns the id
 *         }
 *
 *         public static reconstitute(id: number, email: EmailAddress): Customer
 *         {
 *             return new Customer(Identity.of(id), email);
 *         }
 *     }
 *
 * An entity created with `Identity.pending()` has no id until the
 * database assigns one at its first commit, and `getId()` refuses to
 * answer before then rather than hand back a placeholder.
 *
 * An entity made inside a request belongs to that request: the object
 * the constructor hands back is usable only there, and refuses a read
 * or a write from another request, or after its own has ended, as
 * every object a repository hands out does. A subclass's constructor
 * and field initialisers go on from `super()` on that object, so its
 * fields, JavaScript `#private` ones included, live on the request's
 * own object, and once the Database module is bound its class's methods
 * and accessors check the entity they run on, so one borrowed from the
 * prototype is refused on another request's entity too. Only the
 * entity a member runs on is checked, so a method or a static method
 * that reads another entity's `#private` field reads it unchecked. Keep
 * fields TypeScript-private all the same: a `#private` field takes no
 * trap, so it stores what it is given, uncopied, and hands it out
 * unowned; and a function held in a field, such as an arrow function,
 * closes over the entity, and reads a `#private` field unchecked when
 * another request calls it.
 */
export abstract class Entity<IdType extends EntityKey>
{
    private identity: Identity<IdType>;

    protected constructor(identity: Identity<IdType>)
    {
        this.identity = identity;

        // Handed back in place of `this`, so a subclass's constructor and
        // field initialisers go on from here on the request's own object.
        return EntityOwnership.claim(this);
    }

    /**
     * The entity's id. While the id is pending it throws
     * {@link EntityIdentityNotAssignedError}, naming this entity.
     */
    public getId(): IdType
    {
        const assignment = this.identity.assignment;

        if (assignment.state === "pending")
        {
            throw new EntityIdentityNotAssignedError(readConstructorName(this.constructor));
        }

        return assignment.id;
    }

    /** Whether the id is assigned yet. */
    public hasId(): boolean
    {
        return this.identity.isAssigned();
    }

    /**
     * Whether `other` is the same entity: the same class, compared by
     * reference, with the same id. Two entities whose ids are both
     * pending are the same only when they are the same object.
     */
    public equals(other: Entity<IdType>): boolean
    {
        if (this === other)
        {
            return true;
        }

        if (this.constructor !== other.constructor)
        {
            return false;
        }

        const ownAssignment = this.identity.assignment;
        const otherAssignment = other.identity.assignment;

        return ownAssignment.state === "assigned"
            && otherAssignment.state === "assigned"
            && ownAssignment.id === otherAssignment.id;
    }

    /**
     * Identity protocol: assigns the id the database generated for this
     * entity's insert. Called by the framework only.
     */
    public [EntityIdentityProtocol.ASSIGN](id: IdType): void
    {
        this.identity = Identity.of(id);
    }

    /**
     * Identity protocol: returns the id to pending when the insert that
     * assigned it is rolled back. Called by the framework only.
     */
    public [EntityIdentityProtocol.CLEAR](): void
    {
        this.identity = Identity.pending();
    }

    /**
     * Identity protocol: where this entity's identity stands, read
     * without `getId()`, which refuses a pending id. Called by the
     * framework only.
     */
    public [EntityIdentityProtocol.READ](): IdentityAssignment<IdType>
    {
        return this.identity.assignment;
    }
}
