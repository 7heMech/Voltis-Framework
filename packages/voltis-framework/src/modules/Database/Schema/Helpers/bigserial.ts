import { BigintColumnDefinition } from "#voltis/modules/Database/Schema/Columns/BigintColumnDefinition";
import type { Fresh } from "#voltis/modules/Database/Schema/Types/Fresh";
import type { Override } from "#voltis/modules/Database/Schema/Types/Override";

/** A `bigserial` column — an int8 filled by its sequence; arrives as a string like `bigint()`, decodes the same way. */
export function bigserial(columnName?: string): BigintColumnDefinition<Override<Fresh<string>, { hasDefault: true }>, "bigserial">
{
    return new BigintColumnDefinition("bigserial", { columnName: columnName ?? null });
}
