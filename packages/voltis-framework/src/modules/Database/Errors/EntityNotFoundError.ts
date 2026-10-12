import { RecordNotFoundError } from "@voltis/modules/Database/Errors/RecordNotFoundError";

/**
 * The one `code` an `EntityNotFoundError` carries — this class's member
 * of the `DatabaseRecordNotFoundCode` union. A value outside the union
 * would fail the override's assignability check, so the alias cannot
 * drift.
 */
type EntityNotFoundCode = "database-entity-not-found";

/**
 * A repository's `findOrFail()` — or a repository query's
 * `firstOrFail()` — matched no row and no `notFound` override applied.
 * Subclasses `RecordNotFoundError`, so a userland mapping for that
 * class (a 404, say) covers repository lookups too.
 *
 * Names the table and the statement text, never the key it looked
 * for: a key is a value, and values never reach a message.
 */
export class EntityNotFoundError extends RecordNotFoundError
{
    public static override readonly displayName: string = "EntityNotFoundError";

    public override readonly code: EntityNotFoundCode = "database-entity-not-found";
    public readonly tableName: string;

    public constructor(tableName: string, sql: string, options?: { cause?: unknown })
    {
        super(sql, options);
        this.name = "EntityNotFoundError";
        this.tableName = tableName;

        // The inherited message advises the query builder's first(); a
        // repository's caller needs the repository's own verbs.
        this.message =
            `No row of table '${tableName}' matched — statement: ${sql}. Use find() for lookups that may ` +
            `legitimately match nothing, or pass notFound to findOrFail() to throw an error of your own.`;
    }
}
