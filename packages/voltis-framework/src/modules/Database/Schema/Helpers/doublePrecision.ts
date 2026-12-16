import { NumericColumnDefinition } from "#voltis/modules/Database/Schema/Columns/NumericColumnDefinition";
import type { Fresh } from "#voltis/modules/Database/Schema/Types/Fresh";

/** A `double precision` (float8) column; the cell type is `number`. */
export function doublePrecision(columnName?: string): NumericColumnDefinition<Fresh<number>, "float8">
{
    return new NumericColumnDefinition("float8", { columnName: columnName ?? null });
}
