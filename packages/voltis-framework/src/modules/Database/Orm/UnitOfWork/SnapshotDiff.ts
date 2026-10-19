import { DomainBridge } from "@voltis/modules/Database/Orm/Internal/DomainBridge";
import type { ManagedColumns } from "@voltis/modules/Database/Orm/Types/ManagedColumns";
import type { WriteShape } from "@voltis/modules/Database/Orm/Types/WriteShape";

/**
 * Compares an object's write shape now with its snapshot, column by
 * column, by value — what a commit's UPDATE diff and the request-end
 * report both ask. A column only the snapshot holds counts as changed:
 * a row's column the object no longer holds. The one exception is the
 * version column of a versioned repository when the write shape lacks
 * it: an entity's mapping never returns the version, and its snapshot
 * keeps the version only for the commit's version check.
 */
export class SnapshotDiff
{
    public static readonly displayName: string = "SnapshotDiff";

    /** The columns whose value differs between the write shape and the snapshot. */
    public static changedColumns(writeShape: WriteShape, snapshot: WriteShape, managedColumns: ManagedColumns): readonly string[]
    {
        const versionPropertyName = managedColumns.version?.columnPropertyName ?? null;
        const changedColumns: string[] = [];

        for (const columnPropertyName of new Set([...Object.keys(writeShape), ...Object.keys(snapshot)]))
        {
            if (columnPropertyName === versionPropertyName && Object.hasOwn(writeShape, columnPropertyName) === false)
            {
                continue;
            }

            if (DomainBridge.valuesEqual(writeShape[columnPropertyName], snapshot[columnPropertyName]) === false)
            {
                changedColumns.push(columnPropertyName);
            }
        }

        return changedColumns;
    }
}
