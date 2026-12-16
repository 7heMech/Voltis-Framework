import type { Fresh } from "#voltis/modules/Database/Schema/Types/Fresh";
import type { Instant } from "#voltis/modules/DateTime/Instant";
import type { Override } from "#voltis/modules/Database/Schema/Types/Override";
import type { TemporalColumnDefinition } from "#voltis/modules/Database/Schema/Columns/TemporalColumnDefinition";

/**
 * What `timestamps()` returns, spread into a column map: two
 * `timestamptz(3)` columns defaulted to `now()`, so both are optional
 * in an insert and arrive as `Instant`. Named so userland can annotate
 * a spread's shape.
 */
export type TimestampColumns = {
    readonly createdAt: TemporalColumnDefinition<Override<Fresh<Instant>, { hasDefault: true }>, "timestamptz">;
    readonly updatedAt: TemporalColumnDefinition<Override<Fresh<Instant>, { hasDefault: true }>, "timestamptz">;
};
