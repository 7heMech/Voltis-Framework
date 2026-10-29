import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * Loading a `belongsTo()` relation found a row whose foreign key points
 * at no row of the related table: a key no related row holds in the
 * database, live or retired, or a NOT NULL key holding null. The rows a
 * load starts from are read as they hold them, so an unsaved edit to
 * one's foreign key that names no row trips it; a related row the load
 * read is read as the database stores it, at every level, so an unsaved
 * edit to a key of a related row the request holds never does. A key
 * whose row is retired is no failure: the relation loads `null` for it,
 * or the retired row when the handle asks with `withTrashed()`. A
 * narrowed relation, whose row need not match, is never checked. A
 * dangling key is reported instead of handing back a `null` that either
 * the type rules out or the row's own key contradicts.
 */
export class RelationIntegrityError extends DatabaseError
{
    public static override readonly displayName: string = "RelationIntegrityError";

    public override readonly code = "database-relation-integrity" as const;
    /** The relation's path from the repository's table: `comments.author`. */
    public readonly relationName: string;

    /** The table holding the foreign key. */
    public readonly tableName: string;

    /** The table the foreign key points at. */
    public readonly relatedTableName: string;

    public constructor(relationName: string, tableName: string, relatedTableName: string, options?: { cause?: unknown })
    {
        super(
            `Loading the relation '${relationName}' found a row of table '${tableName}' whose foreign key points at ` +
            `no row of '${relatedTableName}', live or retired. A key the row holds must match a row: put the missing ` +
            `row back or correct the key, or check the relation's declared key.`,
            options
        );
        this.name = "RelationIntegrityError";
        this.relationName = relationName;
        this.tableName = tableName;
        this.relatedTableName = relatedTableName;
    }
}
