import { TemporalColumnDefinition } from "@voltis/modules/Database/Schema/Columns/TemporalColumnDefinition";
import type { Fresh } from "@voltis/modules/Database/Schema/Types/Fresh";
import type { Instant } from "@voltis/modules/DateTime/Instant";

/**
 * A `timestamptz` column — an absolute instant, the framework's
 * `Instant`; its date parts live behind `atZone()`. `timestamptz(3)`
 * records the fractional-seconds precision; the column name stays the
 * last argument.
 */
export function timestamptz(columnName?: string): TemporalColumnDefinition<Fresh<Instant>, "timestamptz">;
export function timestamptz(precision: number, columnName?: string): TemporalColumnDefinition<Fresh<Instant>, "timestamptz">;
export function timestamptz(precisionOrColumnName?: number | string, columnName?: string): TemporalColumnDefinition<Fresh<Instant>, "timestamptz">
{
    const precision = typeof precisionOrColumnName === "number" ? precisionOrColumnName : null;
    const resolvedColumnName = typeof precisionOrColumnName === "string" ? precisionOrColumnName : (columnName ?? null);

    return new TemporalColumnDefinition("timestamptz", { precision }, { columnName: resolvedColumnName });
}
