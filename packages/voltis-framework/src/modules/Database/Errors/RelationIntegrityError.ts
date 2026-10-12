import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * Loading a relation found a row whose NOT NULL foreign key points at
 * no row of the related table. A required relation must resolve, so a
 * dangling key is reported instead of handing back a missing value the
 * type promised was there.
 */
export class RelationIntegrityError extends DatabaseError
{
    public static override readonly displayName: string = "RelationIntegrityError";

    public override readonly code = "database-relation-integrity" as const;
    public readonly relationName: string;

    /** The table holding the foreign key. */
    public readonly tableName: string;

    /** The table the foreign key points at. */
    public readonly relatedTableName: string;

    public constructor(relationName: string, tableName: string, relatedTableName: string, options?: { cause?: unknown })
    {
        super(
            `Loading the relation '${relationName}' found a row of table '${tableName}' whose required foreign key ` +
            `points at no row of '${relatedTableName}'. The key is NOT NULL, so a matching row must exist: restore ` +
            `the missing row, or check the relation's declared key.`,
            options
        );
        this.name = "RelationIntegrityError";
        this.relationName = relationName;
        this.tableName = tableName;
        this.relatedTableName = relatedTableName;
    }
}
