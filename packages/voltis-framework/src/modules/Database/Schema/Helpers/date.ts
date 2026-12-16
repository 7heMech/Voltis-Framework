import { TemporalColumnDefinition } from "#voltis/modules/Database/Schema/Columns/TemporalColumnDefinition";
import type { Fresh } from "#voltis/modules/Database/Schema/Types/Fresh";
import type { LocalDate } from "#voltis/modules/DateTime/LocalDate";

/** A `date` column — a calendar date, the framework's `LocalDate`. */
export function date(columnName?: string): TemporalColumnDefinition<Fresh<LocalDate>, "date">
{
    return new TemporalColumnDefinition("date", { precision: null }, { columnName: columnName ?? null });
}
