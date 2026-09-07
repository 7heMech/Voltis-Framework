import { TemporalColumnDefinition } from "@voltis/modules/Database/Schema/Columns/TemporalColumnDefinition";
import type { Fresh } from "@voltis/modules/Database/Schema/Types/Fresh";
import type { Instant } from "@voltis/modules/DateTime/Instant";

/** A `timestamptz` column — an absolute instant, the framework's `Instant`; its date parts live behind `atZone()`. */
export function timestamptz(columnName?: string): TemporalColumnDefinition<Fresh<Instant>, "timestamptz">
{
    return new TemporalColumnDefinition("timestamptz", { columnName: columnName ?? null });
}
