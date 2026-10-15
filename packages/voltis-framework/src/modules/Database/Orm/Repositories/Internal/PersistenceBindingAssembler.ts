import type { DuplicateTranslator } from "@voltis/modules/Database/Orm/Repositories/Internal/DuplicateTranslator";
import type { PrimaryKeyMatcher } from "@voltis/modules/Database/Orm/Repositories/Internal/PrimaryKeyMatcher";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { ObjectBinding } from "@voltis/modules/Database/Orm/Types/ObjectBinding";
import type { PersistenceBinding } from "@voltis/modules/Database/Orm/Types/PersistenceBinding";
import type { PersistenceMapping } from "@voltis/modules/Database/Orm/Types/PersistenceMapping";

/**
 * Puts together the binding the unit of work tracks and writes one kind
 * of object under: the half every binding shares, read off the table
 * and its primary key — where the object is written, what it is tracked
 * as, how rows are selected by key, and how a broken unique key is
 * reported — with the half that differs between rows, aggregate roots
 * and parts, which the caller supplies.
 */
export class PersistenceBindingAssembler
{
    public static readonly displayName: string = "PersistenceBindingAssembler";

    public static assemble(
        table: AnyTable,
        mapping: PersistenceMapping,
        keyMatcher: PrimaryKeyMatcher,
        duplicates: DuplicateTranslator,
        objectBinding: ObjectBinding
    ): PersistenceBinding
    {
        return {
            mapping: mapping,
            table: table.$definition,
            tableReference: table,
            keyIsDatabaseGenerated: keyMatcher.isDatabaseGenerated,
            readStoredKey: (storedRow) => keyMatcher.readKey(storedRow),
            whereKey: (key) => keyMatcher.whereKey(key),
            whereAnyKey: (keys) => keyMatcher.whereAnyKey(keys),
            duplicates: duplicates,
            ...objectBinding,
        };
    }
}
