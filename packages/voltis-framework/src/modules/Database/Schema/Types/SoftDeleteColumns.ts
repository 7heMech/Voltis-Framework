import type { Fresh } from "@voltis/modules/Database/Schema/Types/Fresh";
import type { Instant } from "@voltis/modules/DateTime/Instant";
import type { Override } from "@voltis/modules/Database/Schema/Types/Override";
import type { TemporalColumnDefinition } from "@voltis/modules/Database/Schema/Columns/TemporalColumnDefinition";

/**
 * What `softDeletes()` returns, spread into a column map: a nullable
 * `timestamptz(3)` column, `null` while the row is live and the
 * deletion instant once it is retired. Named so userland can annotate
 * a spread's shape.
 */
export type SoftDeleteColumns = {
    readonly deletedAt: TemporalColumnDefinition<Override<Fresh<Instant>, { nullable: true }>, "timestamptz">;
};
