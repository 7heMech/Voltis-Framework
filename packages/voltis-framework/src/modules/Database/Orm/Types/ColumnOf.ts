import type { AnyTable } from "#voltis/modules/Database/Orm/Types/AnyTable";
import type { TableReference } from "#voltis/modules/Database/Schema/TableReference";
import type { ColumnDefinitions } from "#voltis/modules/Database/Schema/Types/ColumnDefinitions";
import type { TableColumns } from "#voltis/modules/Database/Schema/Types/TableColumns";

/** One of a table's own column references, such as `posts.publishedAt`. */
export type ColumnOf<TableType extends AnyTable> =
    TableType extends TableReference<infer Alias extends string, infer Definitions extends ColumnDefinitions>
        ? TableColumns<Alias, Definitions>[keyof Definitions & string]
        : never;
