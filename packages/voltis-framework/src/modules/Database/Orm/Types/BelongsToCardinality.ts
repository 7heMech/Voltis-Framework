import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { RelationColumn } from "@voltis/modules/Database/Orm/Types/RelationColumn";
import type { HardDeleteTable } from "@voltis/modules/Database/Schema/Types/HardDeleteTable";

/**
 * What a `belongsTo()` through `Via` holds: a row or `null` when the
 * key column is nullable; otherwise its row when the related table
 * never retires rows, and the row or `null` when it may, since a
 * retired row loads `null`. A table type without its `HardDeleteTable`
 * mark is read as one that may.
 */
export type BelongsToCardinality<TargetTable extends AnyTable, Via extends RelationColumn> =
    Via["$state"]["nullable"] extends true
        ? "one-or-null"
        : TargetTable extends HardDeleteTable ? "one" : "one-unless-retired";
