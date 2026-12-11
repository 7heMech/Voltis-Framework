import { RecordNotFoundError } from "#voltis/modules/Database/Errors/RecordNotFoundError";
import type { EntityNotFoundOperation } from "#voltis/modules/Database/Types/EntityNotFoundOperation";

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
 * Subclasses `RecordNotFoundError`, so it answers 404 at the HTTP
 * boundary as that class does, and a userland mapping of that class
 * covers repository lookups too.
 *
 * Names the call, the table and the statement text, never the key it
 * looked for: a key is a value, and values never reach a message. Its
 * advice names the call's own verbs: `find()` and `findOrFail()`'s
 * `notFound` for a key lookup, `first()` and `firstOrFail()`'s for a
 * query.
 */
export class EntityNotFoundError extends RecordNotFoundError
{
    public static override readonly displayName: string = "EntityNotFoundError";

    public override readonly code: EntityNotFoundCode = "database-entity-not-found";
    public readonly operation: EntityNotFoundOperation;
    public readonly tableName: string;

    public constructor(operation: EntityNotFoundOperation, tableName: string, sql: string, options?: { cause?: unknown })
    {
        super(sql, options);
        this.name = "EntityNotFoundError";
        this.operation = operation;
        this.tableName = tableName;

        // The inherited message advises the query builder's first(); a
        // repository's caller needs the verbs of the call it made.
        this.message = `No row of table '${tableName}' matched — statement: ${sql}. ${EntityNotFoundError.adviceFor(operation)}`;
    }

    private static adviceFor(operation: EntityNotFoundOperation): string
    {
        switch (operation)
        {
            case "findOrFail()":
                return "Use find() for lookups that may legitimately match nothing, or pass notFound to findOrFail() to " +
                    "throw an error of your own.";
            case "firstOrFail()":
                return "Use first() for queries that may legitimately match nothing, or pass notFound to firstOrFail() to " +
                    "throw an error of your own.";
        }
    }
}
