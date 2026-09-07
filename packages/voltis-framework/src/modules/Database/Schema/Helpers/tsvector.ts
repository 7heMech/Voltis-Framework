import { TsVectorColumnDefinition } from "@voltis/modules/Database/Schema/Columns/TsVectorColumnDefinition";
import type { Fresh } from "@voltis/modules/Database/Schema/Types/Fresh";

/** A `tsvector` column: `matches()`; its text form is opaque. */
export function tsvector(columnName?: string): TsVectorColumnDefinition<Fresh<string>>
{
    return new TsVectorColumnDefinition({ columnName: columnName ?? null });
}
