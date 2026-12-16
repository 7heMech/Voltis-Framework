import { DatabaseError } from "#voltis/modules/Database/Errors/DatabaseError";

/**
 * `copyOf()` met an entity the ORM hands out: a domain object, not a row
 * or a value read off one. A copy of its fields would not be the entity
 * — it would carry none of its rules and none of its `#private` state —
 * so an entity's data is handed on as a DTO built from what it exposes.
 */
export class UncopyableEntityError extends DatabaseError
{
    public static override readonly displayName: string = "UncopyableEntityError";

    public override readonly code = "database-uncopyable-entity" as const;
    public readonly entityName: string;

    public constructor(entityName: string, options?: { cause?: unknown })
    {
        super(
            `copyOf() copies a row and the values read off it, not an entity of class '${entityName}': a copy ` +
            `of its fields would carry none of its rules and none of its #private state. Hand its data on as a ` +
            `DTO built from what the entity exposes.`,
            options
        );
        this.name = "UncopyableEntityError";
        this.entityName = entityName;
    }
}
