import { TemporalColumnDefinition } from "@voltis/modules/Database/Schema/Columns/TemporalColumnDefinition";
import type { Fresh } from "@voltis/modules/Database/Schema/Types/Fresh";
import type { LocalDateTime } from "@voltis/modules/DateTime/LocalDateTime";

/**
 * A `timestamp` column — a zone-free wall datetime, the framework's
 * `LocalDateTime`. `timestamp(3)` records the fractional-seconds
 * precision; the column name stays the last argument.
 */
export function timestamp(columnName?: string): TemporalColumnDefinition<Fresh<LocalDateTime>, "timestamp">;
export function timestamp(precision: number, columnName?: string): TemporalColumnDefinition<Fresh<LocalDateTime>, "timestamp">;
export function timestamp(precisionOrColumnName?: number | string, columnName?: string): TemporalColumnDefinition<Fresh<LocalDateTime>, "timestamp">
{
    const precision = typeof precisionOrColumnName === "number" ? precisionOrColumnName : null;
    const resolvedColumnName = typeof precisionOrColumnName === "string" ? precisionOrColumnName : (columnName ?? null);

    return new TemporalColumnDefinition("timestamp", { precision }, { columnName: resolvedColumnName });
}
