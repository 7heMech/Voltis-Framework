import { NumericColumnDefinition } from "#voltis/modules/Database/Schema/Columns/NumericColumnDefinition";
import type { Fresh } from "#voltis/modules/Database/Schema/Types/Fresh";

/** A `real` (float4) column; the cell type is `number`. */
export function real(columnName?: string): NumericColumnDefinition<Fresh<number>, "float4">
{
    return new NumericColumnDefinition("float4", { columnName: columnName ?? null });
}
