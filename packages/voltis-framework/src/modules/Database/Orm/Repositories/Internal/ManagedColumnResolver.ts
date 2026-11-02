import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { ManagedColumns } from "@voltis/modules/Database/Orm/Types/ManagedColumns";

/**
 * The columns a commit writes itself for a binding's objects, read off
 * their table's declaration: its `versionColumn`, `timestamps` and
 * `softDeletes` options, each checked when the table was declared.
 */
export class ManagedColumnResolver
{
    public static readonly displayName: string = "ManagedColumnResolver";

    /**
     * The columns a commit writes itself for the objects a repository
     * writes, its own or an aggregate's parts: every one the table
     * declares. `repositoryName` names the repository that reports a
     * version column the database holds no integer in.
     */
    public static forRepository(repositoryName: string, table: AnyTable): ManagedColumns
    {
        const definition = table.$definition;

        return {
            version: definition.versionColumn === null ? null : { columnPropertyName: definition.versionColumn, repositoryName: repositoryName },
            createdAt: definition.timestampColumns?.createdAt ?? null,
            updatedAt: definition.timestampColumns?.updatedAt ?? null,
            softDelete: definition.softDeleteColumn,
        };
    }

    /**
     * The columns a binding that tracks rows for reading needs — the rows
     * a relation loads, which a commit writes through their repository's
     * own binding: only the soft-delete column, which says whether a row
     * is retired.
     */
    public static forReadOnlyRows(table: AnyTable): ManagedColumns
    {
        return { version: null, createdAt: null, updatedAt: null, softDelete: table.$definition.softDeleteColumn };
    }
}
