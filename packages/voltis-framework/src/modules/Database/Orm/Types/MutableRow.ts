import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { HandedOutCell } from "@voltis/modules/Database/Orm/Types/HandedOutCell";
import type { InferRow } from "@voltis/modules/Database/Schema/Types/InferRow";

/**
 * A row as a table repository hands it out: the table's row with every
 * column writable, so it can be changed and staged as the same object,
 * and a bytes cell read-only, since it is read as a copy. The query
 * builder's own rows stay readonly.
 */
export type MutableRow<TableType extends AnyTable> = {
    -readonly [ColumnPropertyName in keyof InferRow<TableType>]: HandedOutCell<InferRow<TableType>[ColumnPropertyName]>;
};
