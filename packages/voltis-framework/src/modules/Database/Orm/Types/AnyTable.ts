import type { TableReference } from "#voltis/modules/Database/Schema/TableReference";
import type { ColumnDefinitions } from "#voltis/modules/Database/Schema/Types/ColumnDefinitions";

/**
 * Any declared table: what a repository's `table` holds. The table's
 * metadata half, since the column references a table carries are named
 * by its declaration and no single type covers every set of them.
 */
export type AnyTable = TableReference<string, ColumnDefinitions>;
