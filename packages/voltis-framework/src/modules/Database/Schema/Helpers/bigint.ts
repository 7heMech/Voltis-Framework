import { BigintColumnDefinition } from "@voltis/modules/Database/Schema/Columns/BigintColumnDefinition";
import type { Fresh } from "@voltis/modules/Database/Schema/Types/Fresh";

/** A `bigint` (int8) column — arrives as a STRING under the pinned contract; declare `.asNumber()` (guarded) or `.asBigInt()` (exact) to decode. */
export function bigint(columnName?: string): BigintColumnDefinition<Fresh<string>, "int8">
{
    return new BigintColumnDefinition("int8", { columnName: columnName ?? null });
}
