import type { ColumnDefinition } from "@voltis/modules/Database/Schema/ColumnDefinition";
import type { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";
import type { ColumnState } from "@voltis/modules/Database/Schema/Types/ColumnState";

/** One declared column after the table's naming rule ran: the property, the SQL column name it resolved to, and its declaration. */
export type ResolvedColumn = {
    readonly propertyName: string;
    readonly columnName: string;
    readonly definition: ColumnDefinition<ColumnState, ColumnFamily, string>;
};
