import { TextColumnDefinition } from "#voltis/modules/Database/Schema/Columns/TextColumnDefinition";
import type { Fresh } from "#voltis/modules/Database/Schema/Types/Fresh";

/** A `text` column. */
export function text(columnName?: string): TextColumnDefinition<Fresh<string>, "text">
{
    return new TextColumnDefinition("text", { hasPatternOperators: true, allowedValues: null, collation: null, maximumLength: null }, { columnName: columnName ?? null });
}
