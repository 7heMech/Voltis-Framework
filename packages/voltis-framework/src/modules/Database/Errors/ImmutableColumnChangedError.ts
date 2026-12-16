import { DatabaseError } from "#voltis/modules/Database/Errors/DatabaseError";
import { PersistedSubject } from "#voltis/modules/Database/Orm/Internal/PersistedSubject";
import type { ImmutableColumnKind } from "#voltis/modules/Database/Types/ImmutableColumnKind";

/**
 * A staged object's primary-key, generated or version column was
 * changed by hand since it was loaded, or a new object holds a value in
 * its version column. Refused before any SQL is sent: an UPDATE's
 * `WHERE` comes from the key recorded at load, so a changed key would
 * otherwise write one row's values to another, and the unit of work
 * keeps the version itself — a new row takes it from the column's
 * default, and each commit moves it on. `isNewObject` says which object
 * was refused. Names the column, never its value.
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

    /**
     * Whether the object was new: `true` for a new object holding a
     * version, the one column a new object is refused for, and `false`
     * for a loaded object whose column changed.
     */
    public readonly isNewObject: boolean;

    public constructor(
        tableName: string,
        entityName: string | null,
        columnName: string,
        columnKind: ImmutableColumnKind,
        isNewObject: false,
        options?: { cause?: unknown }
    );
    public constructor(
        tableName: string,
        entityName: string | null,
        columnName: string,
        columnKind: "version",
        isNewObject: true,
        options?: { cause?: unknown }
    );
    public constructor(
        tableName: string,
        entityName: string | null,
        columnName: string,
        columnKind: ImmutableColumnKind,
        isNewObject: boolean,
        options?: { cause?: unknown }
    )
    {
        super(
            ImmutableColumnChangedError.messageFor(PersistedSubject.describe(tableName, entityName), columnName, columnKind, isNewObject),
            options
        );
        this.name = "ImmutableColumnChangedError";
        this.tableName = tableName;
        this.entityName = entityName;
        this.columnName = columnName;
        this.columnKind = columnKind;
        this.isNewObject = isNewObject;
    }

    private static messageFor(subject: string, columnName: string, columnKind: ImmutableColumnKind, isNewObject: boolean): string
    {
        if (isNewObject)
        {
            return `The unit of work cannot write ${subject}: it is new, and holds a value in its version column ` +
                `'${columnName}'. A new row takes its version from the column's default, and each commit moves it ` +
                `on, so the application never writes it: leave it unset.`;
        }

        return `The unit of work cannot write ${subject}: its ${columnKind} column '${columnName}' changed since it ` +
            `was loaded. ${ImmutableColumnChangedError.remedyFor(columnKind)}`;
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
