import { NumericColumnDefinition } from "@voltis/modules/Database/Schema/Columns/NumericColumnDefinition";
import type { Fresh } from "@voltis/modules/Database/Schema/Types/Fresh";

/** A `numeric` column — arbitrary precision arrives as a STRING (the pinned contract); no float64 decode exists because it would lose precision silently. */
export function numeric(columnName?: string): NumericColumnDefinition<Fresh<string>, "numeric">
{
    return new NumericColumnDefinition("numeric", { columnName: columnName ?? null });
}
