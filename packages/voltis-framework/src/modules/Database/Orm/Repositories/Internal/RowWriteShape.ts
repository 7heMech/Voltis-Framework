import type { WriteShape } from "#voltis/modules/Database/Orm/Types/WriteShape";
import type { TableDefinition } from "#voltis/modules/Database/Schema/TableDefinition";
import type { DatabaseValue } from "#voltis/modules/Database/Types/DatabaseValue";

/**
 * A table repository row's write shape: the cell of every declared
 * column the row holds, generated columns included so a commit can see
 * one changed by hand. Anything else on the row — a loaded relation, a
 * key of the application's own — is ignored.
 */
export class RowWriteShape
{
    public static readonly displayName: string = "RowWriteShape";

    /**
     * Reads a row's column values off the row object, keyed by column
     * property name, leaving out every other property it carries.
     *
     * A table repository hands out the row object itself, writable, so
     * the application can hang more on it than its columns. The unit of
     * work snapshots this shape when a row is loaded, then compares a
     * later read against that snapshot to tell whether the row changed.
     * Reading only the declared columns keeps a loaded relation or a key
     * of the application's own out of that comparison, so neither is
     * mistaken for a column or reported as a change.
     *
     * A column missing from the row is left out rather than read as
     * `undefined`, so the shape never claims a value the row does not
     * hold. A row from `make()`, for one, lacks the columns the database
     * fills until its commit.
     *
     * ```ts
     * // posts declares id, title and a generated wordCount column
     * const post = {
     *     id: "0192f4c1-7a3e-7c40-9b1d-2f6e8a1c5d34",
     *     title: "Renamed",
     *     wordCount: 412,
     *     comments: [firstComment],   // a loaded relation
     *     isPinned: true,             // the application's own key
     * };
     *
     * RowWriteShape.read(posts.$definition, post);
     * // → { id: "0192f4c1-…", title: "Renamed", wordCount: 412 }
     * ```
     */
    public static read(definition: TableDefinition, row: object): WriteShape
    {
        const writeShape: Record<string, DatabaseValue> = {};

        for (const column of definition.columns)
        {
            if (Object.hasOwn(row, column.propertyName))
            {
                writeShape[column.propertyName] = Reflect.get(row, column.propertyName) as DatabaseValue;
            }
        }

        return writeShape;
    }
}
