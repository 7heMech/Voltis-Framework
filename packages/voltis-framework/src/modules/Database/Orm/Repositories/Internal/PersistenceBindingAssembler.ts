import type { DuplicateTranslator } from "@voltis/modules/Database/Orm/Repositories/Internal/DuplicateTranslator";
import type { PrimaryKeyMatcher } from "@voltis/modules/Database/Orm/Repositories/Internal/PrimaryKeyMatcher";
import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { ManagedColumns } from "@voltis/modules/Database/Orm/Types/ManagedColumns";
import type { ObjectBinding } from "@voltis/modules/Database/Orm/Types/ObjectBinding";
import type { PersistenceBinding } from "@voltis/modules/Database/Orm/Types/PersistenceBinding";
import type { PersistenceMapping } from "@voltis/modules/Database/Orm/Types/PersistenceMapping";

/**
 * Puts together the binding the unit of work tracks and writes one kind
 * of object under: the half every binding shares, read off the table
 * and its primary key — where the object is written, what it is tracked
 * as, how rows are selected by key, how a broken unique key is
 * reported, and which columns a commit writes itself — with the half
 * that differs between rows, aggregate roots and parts, which the
 * caller supplies.
 */
export class PersistenceBindingAssembler
{
    public static readonly displayName: string = "PersistenceBindingAssembler";

    public static assemble(
        table: AnyTable,
        mapping: PersistenceMapping,
        keyMatcher: PrimaryKeyMatcher,
        duplicates: DuplicateTranslator,
        managedColumns: ManagedColumns,
        objectBinding: ObjectBinding
    ): PersistenceBinding
    {
        return {
            mapping: mapping,
            table: table.$definition,
            tableReference: table,
            keyIsDatabaseGenerated: keyMatcher.isDatabaseGenerated,
            readStoredKey: (storedRow) => keyMatcher.readStoredKey(storedRow),
            storedFormOfKey: (key) => keyMatcher.storedFormOf(key),
            whereKey: (key) => keyMatcher.whereKey(key),
            whereAnyKey: (keys) => keyMatcher.whereAnyKey(keys),
            duplicates: duplicates,
            managedColumns: managedColumns,
            ...objectBinding,
        };
    }
}
