import { NumericColumnDefinition } from "@voltis/modules/Database/Schema/Columns/NumericColumnDefinition";
import type { Fresh } from "@voltis/modules/Database/Schema/Types/Fresh";

/** A `smallint` (int2) column; the cell type is `number`. */
export function smallint(columnName?: string): NumericColumnDefinition<Fresh<number>, "int2">
{
    return new NumericColumnDefinition("int2", { columnName: columnName ?? null });
}
