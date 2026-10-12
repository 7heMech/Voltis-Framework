import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { InferRow } from "@voltis/modules/Database/Schema/Types/InferRow";

/**
 * A row as a table repository hands it out: the table's row with every
 * column writable, so it can be changed and staged as the same object.
 * The query builder's own rows stay readonly.
 */
export type MutableRow<TableType extends AnyTable> = {
    -readonly [ColumnPropertyName in keyof InferRow<TableType>]: InferRow<TableType>[ColumnPropertyName];
};
