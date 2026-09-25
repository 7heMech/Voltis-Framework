import { DecimalColumnDefinition } from "@voltis/modules/Database/Schema/Columns/DecimalColumnDefinition";
import type { Fresh } from "@voltis/modules/Database/Schema/Types/Fresh";

/**
 * A `numeric` column — arbitrary precision arrives as a STRING (the
 * pinned contract); no float64 decode exists because it would lose
 * precision silently. `numeric(precision, scale)` records both,
 * `numeric(precision)` records a scale of 0 (what Postgres means by
 * it), and the column name stays the last argument.
 */
export function numeric(columnName?: string): DecimalColumnDefinition<Fresh<string>>;
export function numeric(precision: number, columnName?: string): DecimalColumnDefinition<Fresh<string>>;
export function numeric(precision: number, scale: number, columnName?: string): DecimalColumnDefinition<Fresh<string>>;
export function numeric(
    precisionOrColumnName?: number | string,
    scaleOrColumnName?: number | string,
    columnName?: string
): DecimalColumnDefinition<Fresh<string>>
{
    if (typeof precisionOrColumnName !== "number")
    {
        return new DecimalColumnDefinition({ precision: null, scale: null }, { columnName: precisionOrColumnName ?? null });
    }

    const scale = typeof scaleOrColumnName === "number" ? scaleOrColumnName : 0;
    const resolvedColumnName = typeof scaleOrColumnName === "string" ? scaleOrColumnName : (columnName ?? null);

    return new DecimalColumnDefinition({ precision: precisionOrColumnName, scale }, { columnName: resolvedColumnName });
}
