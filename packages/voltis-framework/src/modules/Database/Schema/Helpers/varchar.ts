import { TextColumnDefinition } from "@voltis/modules/Database/Schema/Columns/TextColumnDefinition";
import type { Fresh } from "@voltis/modules/Database/Schema/Types/Fresh";

/** A `varchar` column (unbounded — lengths are a migrations-phase declaration). */
export function varchar(columnName?: string): TextColumnDefinition<Fresh<string>, "varchar">
{
    return new TextColumnDefinition("varchar", { hasPatternOperators: true, allowedValues: null, collation: null }, { columnName: columnName ?? null });
}
