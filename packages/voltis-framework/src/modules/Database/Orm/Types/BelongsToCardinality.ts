import type { AnyTable } from "#voltis/modules/Database/Orm/Types/AnyTable";
import type { RelationColumn } from "#voltis/modules/Database/Orm/Types/RelationColumn";
import type { NoSoftDeletesTable } from "#voltis/modules/Database/Schema/Types/NoSoftDeletesTable";

/**
 * What a `belongsTo()` through `Via` holds: a row or `null` when the
 * key column is nullable; otherwise its row when the related table
 * never retires rows, and the row or `null` when it may, since a
 * retired row loads `null`. A table type without its
 * `NoSoftDeletesTable` mark is read as one that may.
 */
export type BelongsToCardinality<TargetTable extends AnyTable, Via extends RelationColumn> =
    Via["$state"]["nullable"] extends true
        ? "one-or-null"
        : TargetTable extends NoSoftDeletesTable ? "one" : "one-unless-retired";
