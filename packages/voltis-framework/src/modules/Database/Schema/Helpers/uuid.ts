import { TextColumnDefinition } from "@voltis/modules/Database/Schema/Columns/TextColumnDefinition";
import type { Fresh } from "@voltis/modules/Database/Schema/Types/Fresh";

/** A `uuid` column — text without pattern operators: a uuid is compared, never matched. */
export function uuid(columnName?: string): TextColumnDefinition<Fresh<string>, "uuid">
{
    return new TextColumnDefinition("uuid", { hasPatternOperators: false, allowedValues: null, collation: null, maximumLength: null }, { columnName: columnName ?? null });
}
