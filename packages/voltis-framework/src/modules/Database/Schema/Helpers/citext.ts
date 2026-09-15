import { TextColumnDefinition } from "@voltis/modules/Database/Schema/Columns/TextColumnDefinition";
import type { Fresh } from "@voltis/modules/Database/Schema/Types/Fresh";

/** A `citext` column — case-insensitive text (the extension type). */
export function citext(columnName?: string): TextColumnDefinition<Fresh<string>, "citext">
{
    return new TextColumnDefinition("citext", { hasPatternOperators: true, allowedValues: null, collation: null, maximumLength: null }, { columnName: columnName ?? null });
}
