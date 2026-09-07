import { TemporalColumnDefinition } from "@voltis/modules/Database/Schema/Columns/TemporalColumnDefinition";
import type { Fresh } from "@voltis/modules/Database/Schema/Types/Fresh";
import type { LocalTime } from "@voltis/modules/DateTime/LocalTime";

/** A `time` column — a wall time, the framework's `LocalTime`. */
export function time(columnName?: string): TemporalColumnDefinition<Fresh<LocalTime>, "time">
{
    return new TemporalColumnDefinition("time", { columnName: columnName ?? null });
}
