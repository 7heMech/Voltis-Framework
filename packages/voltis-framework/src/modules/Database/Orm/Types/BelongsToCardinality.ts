import type { AnyTable } from "@voltis/modules/Database/Orm/Types/AnyTable";
import type { RelationColumn } from "@voltis/modules/Database/Orm/Types/RelationColumn";
import type { SoftDeleteTable } from "@voltis/modules/Database/Schema/Types/SoftDeleteTable";

/**
 * What a `belongsTo()` through `Via` holds: a row or `null` when the
 * key column is nullable; otherwise its row, unless the related table
 * has the `softDeletes` option, whose retired rows load `null`.
 */
export type BelongsToCardinality<TargetTable extends AnyTable, Via extends RelationColumn> =
    Via["$state"]["nullable"] extends true
        ? "one-or-null"
        : TargetTable extends SoftDeleteTable ? "one-unless-retired" : "one";
