import { DomainModelError } from "@voltis/modules/Domain/Errors/DomainModelError";

/**
 * Thrown by `Entity.getId()` while the entity's id is still pending:
 * it was created with `Identity.pending()`, and the database assigns
 * the id when the entity is first committed.
 */
export class EntityIdentityNotAssignedError extends DomainModelError
{
    public static override readonly displayName: string = "EntityIdentityNotAssignedError";

    public override readonly code = "domain-entity-identity-not-assigned" as const;

    /** The entity's class, read minification-safely. */
    public readonly entityName: string;

    public constructor(entityName: string, options?: { cause?: unknown })
    {
        super(
            `${entityName}'s id is not assigned yet: it was created with Identity.pending(), so the database ` +
            "assigns the id when the entity is first committed. Commit before reading the id, inside " +
            "transactional() if it is needed mid-operation.",
            options
        );
        this.name = "EntityIdentityNotAssignedError";
        this.entityName = entityName;
    }
}
