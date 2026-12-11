import { TemporalColumnDefinition } from "#voltis/modules/Database/Schema/Columns/TemporalColumnDefinition";
import type { Fresh } from "#voltis/modules/Database/Schema/Types/Fresh";
import type { LocalTime } from "#voltis/modules/DateTime/LocalTime";

/**
 * A `time` column — a wall time, the framework's `LocalTime`.
 * `time(3)` records the fractional-seconds precision; the column name
 * stays the last argument.
 */
export function time(columnName?: string): TemporalColumnDefinition<Fresh<LocalTime>, "time">;
export function time(precision: number, columnName?: string): TemporalColumnDefinition<Fresh<LocalTime>, "time">;
export function time(precisionOrColumnName?: number | string, columnName?: string): TemporalColumnDefinition<Fresh<LocalTime>, "time">
{
    const precision = typeof precisionOrColumnName === "number" ? precisionOrColumnName : null;
    const resolvedColumnName = typeof precisionOrColumnName === "string" ? precisionOrColumnName : (columnName ?? null);

    return new TemporalColumnDefinition("time", { precision }, { columnName: resolvedColumnName });
}
