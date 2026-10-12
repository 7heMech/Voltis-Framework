import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { ColumnOf } from "@voltis/modules/Database/Orm/Types/ColumnOf";

/**
 * A repository's `timestamps` declaration: `false` (the default) stamps
 * nothing, `true` stamps the conventional `createdAt` / `updatedAt`
 * columns, and an object names the two columns to stamp.
 */
export type RepositoryTimestamps<TableType extends AnyTable> =
    | boolean
    | { readonly createdAt: ColumnOf<TableType>; readonly updatedAt: ColumnOf<TableType> };
