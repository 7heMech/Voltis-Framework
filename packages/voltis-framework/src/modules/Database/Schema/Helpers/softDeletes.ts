import { timestamptz } from "#voltis/modules/Database/Schema/Helpers/timestamptz";
import type { SoftDeleteColumns } from "#voltis/modules/Database/Schema/Types/SoftDeleteColumns";

/**
 * The conventional soft-delete marker, spread into a column map —
 * `...softDeletes()`: `deletedAt` as a nullable `timestamptz(3)`,
 * `null` while the row is live. Fresh declarations per call. The helper
 * declares the column only; the table's `softDeletes: true` option,
 * which means this column, is what makes every query-builder and
 * repository read hide retired rows, and a repository's `remove()`
 * retire a row rather than delete it.
 *
 * ```ts
 * table('users', { id: idPrimaryKey(), ...softDeletes() }, { softDeletes: true });
 * ```
 */
export function softDeletes(): SoftDeleteColumns
{
    return {
        deletedAt: timestamptz(3).nullable(),
    };
}
