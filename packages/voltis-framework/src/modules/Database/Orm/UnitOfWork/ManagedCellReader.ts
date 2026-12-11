import type { PersistenceBinding } from "#voltis/modules/Database/Orm/Types/PersistenceBinding";
import type { WriteShape } from "#voltis/modules/Database/Orm/Types/WriteShape";
import type { DatabaseRow } from "#voltis/modules/Database/Types/DatabaseRow";
import type { DatabaseValue } from "#voltis/modules/Database/Types/DatabaseValue";

/**
 * Reads what the unit of work records about an object from the row the
 * database stored for it — when the object is loaded, and when its
 * INSERT returns — beside its write shape: the version it was stored
 * with, which an entity's mapping never returns, and whether the row is
 * retired.
 */
export class ManagedCellReader
{
    public static readonly displayName: string = "ManagedCellReader";

    /**
     * The snapshot to record for an object stored as `storedRow`: its
     * write shape, with the version the row holds on a versioned
     * binding, so a commit can require it. A row's write shape holds the
     * version already; an entity's does not.
     */
    public static snapshotShape(binding: PersistenceBinding, writeShape: WriteShape, storedRow: DatabaseRow): WriteShape
    {
        const versionPropertyName = binding.managedColumns.version?.columnPropertyName ?? null;

        if (versionPropertyName === null)
        {
            return writeShape;
        }

        return { ...writeShape, [versionPropertyName]: (storedRow[versionPropertyName] ?? null) as DatabaseValue };
    }

    /** Whether `storedRow` is retired: its table soft-deletes, and its soft-delete column holds a value. */
    public static isRetired(binding: PersistenceBinding, storedRow: DatabaseRow): boolean
    {
        const softDeletePropertyName = binding.managedColumns.softDelete;

        return softDeletePropertyName !== null && (storedRow[softDeletePropertyName] ?? null) !== null;
    }
}
