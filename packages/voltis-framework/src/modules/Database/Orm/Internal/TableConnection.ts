import { getGlobalDatabaseManager } from "#voltis/modules/Database/Internal/GlobalDatabaseManagerAccessor";
import type { TableDefinition } from "#voltis/modules/Database/Schema/TableDefinition";

/**
 * The connection the unit of work writes a table through: the table's
 * own `connection` option, or the default connection. A commit is
 * planned against it, and a staging belongs to the transaction open on
 * it, since only that transaction can take the write.
 */
export class TableConnection
{
    public static readonly displayName: string = "TableConnection";

    public static nameOf(table: TableDefinition): string
    {
        return table.connection ?? getGlobalDatabaseManager().defaultConnectionName();
    }
}
