import { JsonColumnDefinition } from "@voltis/modules/Database/Schema/Columns/JsonColumnDefinition";
import type { Fresh } from "@voltis/modules/Database/Schema/Types/Fresh";

/** A `json` column over a declared shape — path access, `arrayLength()` and `toJsonb()` only; prefer `jsonb()` unless the exact text must be preserved. */
export function json<Shape = unknown>(columnName?: string): JsonColumnDefinition<Fresh<Shape>, "json">
{
    return new JsonColumnDefinition("json", { columnName: columnName ?? null });
}
