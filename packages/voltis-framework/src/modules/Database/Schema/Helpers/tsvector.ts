import { TsVectorColumnDefinition } from "@voltis/modules/Database/Schema/Columns/TsVectorColumnDefinition";
import type { Fresh } from "@voltis/modules/Database/Schema/Types/Fresh";

/** A `tsvector` column: `matches()`; its text form is opaque. Chain `.configuration('english')` to pin what a search string parses under. */
export function tsvector(columnName?: string): TsVectorColumnDefinition<Fresh<string>>
{
    return new TsVectorColumnDefinition({ textSearchConfiguration: null }, { columnName: columnName ?? null });
}
