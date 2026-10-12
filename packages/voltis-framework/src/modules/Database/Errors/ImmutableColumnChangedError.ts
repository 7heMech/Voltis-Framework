import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";
import { PersistedSubject } from "@voltis/modules/Database/Orm/Internal/PersistedSubject";
import type { ImmutableColumnKind } from "@voltis/modules/Database/Types/ImmutableColumnKind";

/**
 * A staged object's primary-key, generated or version column was
 * changed by hand since it was loaded. Refused before any SQL is sent:
 * an UPDATE's `WHERE` comes from the key recorded at load, so a changed
 * key would otherwise write one row's values to another. Names the
 * column, never its value.
 */
export class ImmutableColumnChangedError extends DatabaseError
{
    public static override readonly displayName: string = "ImmutableColumnChangedError";

    public override readonly code = "database-immutable-column-changed" as const;
    public readonly tableName: string;

    /** The entity's class name, or `null` for a row. */
    public readonly entityName: string | null;

    public readonly columnName: string;
    public readonly columnKind: ImmutableColumnKind;

    public constructor(
        tableName: string,
        entityName: string | null,
        columnName: string,
        columnKind: ImmutableColumnKind,
        options?: { cause?: unknown }
    )
    {
        super(
            `The unit of work cannot write ${PersistedSubject.describe(tableName, entityName)}: its ` +
            `${columnKind} column '${columnName}' changed since it was ` +
            `loaded. ${ImmutableColumnChangedError.remedyFor(columnKind)}`,
            options
        );
        this.name = "ImmutableColumnChangedError";
        this.tableName = tableName;
        this.entityName = entityName;
        this.columnName = columnName;
        this.columnKind = columnKind;
    }

    private static remedyFor(columnKind: ImmutableColumnKind): string
    {
        switch (columnKind)
        {
            case "primary-key":
                return "A key decides which row an UPDATE lands on, so it never changes: create a new object with " +
                    "the new key and remove the old one.";
            case "generated":
                return "The database computes a generated column, so the application never writes it: leave it " +
                    "as loaded.";
            case "version":
                return "The unit of work moves the version on each UPDATE, so the application never writes it: " +
                    "leave it as loaded.";
        }
    }
}
