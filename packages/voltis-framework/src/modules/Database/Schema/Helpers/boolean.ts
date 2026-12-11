import { BooleanColumnDefinition } from "#voltis/modules/Database/Schema/Columns/BooleanColumnDefinition";
import type { Fresh } from "#voltis/modules/Database/Schema/Types/Fresh";

/** A `boolean` column. */
export function boolean(columnName?: string): BooleanColumnDefinition<Fresh<boolean>>
{
    return new BooleanColumnDefinition({ columnName: columnName ?? null });
}
