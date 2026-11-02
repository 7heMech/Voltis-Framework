import { ArrayColumnDefinition } from "@voltis/modules/Database/Schema/Columns/ArrayColumnDefinition";
import { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import type { ColumnDefinition } from "@voltis/modules/Database/Schema/ColumnDefinition";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";

/**
 * The column types the ORM keys rows by: a table's primary key, the
 * columns a relation matches rows on, and a part's via column. A key is
 * tracked and written by its decoded value, which is safe only where
 * that value names exactly one stored value, so two stored keys never
 * decode alike and a WHERE built from the decoded key finds the row it
 * came from. These types do, and are tested to: the integer family,
 * uuid, text, varchar and citext, date, an enum, bytea and jsonb, and
 * an array of any of them. Any other type is refused as a key, before
 * any SQL, as not yet proven: a timestamp or time, for one, decodes to
 * milliseconds while the server stores microseconds, and `numeric`
 * writes one value in several ways, so the ORM could take one row for
 * another.
 */
export class KeyColumnTypes
{
    public static readonly displayName: string = "KeyColumnTypes";

    private static readonly SUPPORTED_SQL_TYPES: ReadonlySet<string> = new Set([
        "int2",
        "int4",
        "int8",
        "serial",
        "bigserial",
        "uuid",
        "text",
        "varchar",
        "citext",
        "date",
        "bytea",
        "jsonb",
    ]);

    /** Whether the ORM keys rows by a column of this declaration's type. */
    public static isSupported(definition: ColumnDefinition<ColumnState, ColumnFamily, string>): boolean
    {
        if (definition instanceof ArrayColumnDefinition)
        {
            return KeyColumnTypes.isSupported(definition.elementDefinition);
        }

        return definition.family === ColumnFamily.Enum || KeyColumnTypes.SUPPORTED_SQL_TYPES.has(definition.sqlType);
    }

    /**
     * Why a key over `columnDescription`, a column of type `sqlType`, is
     * refused, for a `RepositoryDefinitionError` to give: the type, the
     * reason and the way round it.
     */
    public static unsupportedKeyProblem(columnDescription: string, sqlType: string): string
    {
        return `${columnDescription} is a '${sqlType}' column, which the ORM does not key rows by yet: a value read ` +
            `from a column of that type can stand for more than one stored value, so the ORM could take one row for ` +
            `another. Key the table by an integer, uuid, text, date or enum column, or read and write it through ` +
            `the query builder.`;
    }
}
