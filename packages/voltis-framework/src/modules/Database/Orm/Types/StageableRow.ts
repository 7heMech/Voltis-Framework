import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { InferRow } from "@voltis/modules/Database/Schema/Types/InferRow";

/**
 * What a table repository stages, removes and hands to `persisted()`: a
 * row it handed out, or one made with `make()`, which holds only the
 * columns given.
 */
export type StageableRow<TableType extends AnyTable> = {
    -readonly [ColumnPropertyName in keyof InferRow<TableType>]?: InferRow<TableType>[ColumnPropertyName];
};
