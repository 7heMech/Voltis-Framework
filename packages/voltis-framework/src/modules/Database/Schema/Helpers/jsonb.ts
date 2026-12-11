import { JsonColumnDefinition } from "#voltis/modules/Database/Schema/Columns/JsonColumnDefinition";
import type { Fresh } from "#voltis/modules/Database/Schema/Types/Fresh";

/** A `jsonb` column over a declared shape — the shape is the declared truth (a type alias, per the `DatabaseRow` caveat). */
export function jsonb<Shape = unknown>(columnName?: string): JsonColumnDefinition<Fresh<Shape>, "jsonb">
{
    return new JsonColumnDefinition("jsonb", { columnName: columnName ?? null });
}
