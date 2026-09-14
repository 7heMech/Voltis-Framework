import { NumericColumnDefinition } from "@voltis/modules/Database/Schema/Columns/NumericColumnDefinition";
import type { Fresh } from "@voltis/modules/Database/Schema/Types/Fresh";
import type { Override } from "@voltis/modules/Database/Schema/Types/Override";

/** A `serial` column — an int4 filled by its sequence, so the insert shape makes it optional. */
export function serial(columnName?: string): NumericColumnDefinition<Override<Fresh<number>, { hasDefault: true }>, "serial">
{
    return new NumericColumnDefinition("serial", { columnName: columnName ?? null });
}
