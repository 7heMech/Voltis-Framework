import { timestamptz } from "@voltis/modules/Database/Schema/Helpers/timestamptz";
import type { SoftDeleteColumns } from "@voltis/modules/Database/Schema/Types/SoftDeleteColumns";

/**
 * The conventional soft-delete marker, spread into a column map —
 * `...softDeletes()`: `deletedAt` as a nullable `timestamptz(3)`,
 * `null` while the row is live. Fresh declarations per call. Nothing
 * filters retired rows out of a query yet — that is the caller's to
 * do.
 */
export function softDeletes(): SoftDeleteColumns
{
    return {
        deletedAt: timestamptz(3).nullable(),
    };
}
