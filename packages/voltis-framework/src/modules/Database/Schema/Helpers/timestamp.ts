import { TemporalColumnDefinition } from "@voltis/modules/Database/Schema/Columns/TemporalColumnDefinition";
import type { Fresh } from "@voltis/modules/Database/Schema/Types/Fresh";
import type { LocalDateTime } from "@voltis/modules/DateTime/LocalDateTime";

/** A `timestamp` column — a zone-free wall datetime, the framework's `LocalDateTime`. */
export function timestamp(columnName?: string): TemporalColumnDefinition<Fresh<LocalDateTime>, "timestamp">
{
    return new TemporalColumnDefinition("timestamp", { columnName: columnName ?? null });
}
