import { NumericColumnDefinition } from "#voltis/modules/Database/Schema/Columns/NumericColumnDefinition";
import type { Fresh } from "#voltis/modules/Database/Schema/Types/Fresh";

/** An `integer` (int4) column; the cell type is `number`. */
export function integer(columnName?: string): NumericColumnDefinition<Fresh<number>, "int4">
{
    return new NumericColumnDefinition("int4", { columnName: columnName ?? null });
}
