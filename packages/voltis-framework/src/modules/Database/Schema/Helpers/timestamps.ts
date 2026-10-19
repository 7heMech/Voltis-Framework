import { now } from "@voltis/modules/Database/Query/Helpers/now";
import { timestamptz } from "@voltis/modules/Database/Schema/Helpers/timestamptz";
import type { TimestampColumns } from "@voltis/modules/Database/Schema/Types/TimestampColumns";

/**
 * The conventional audit pair, spread into a column map —
 * `...timestamps()`: `createdAt` and `updatedAt` as `timestamptz(3)`
 * defaulted to `now()`, so both are optional in an insert. Fresh
 * declarations per call: two tables never share one column object.
 * The table's `timestamps: true` option is what turns stamping on: then
 * repository commits and query-builder writes stamp both on an INSERT
 * of values and `updatedAt` on an UPDATE — a builder UPDATE of
 * increments alone only under `withTimestamps()` — a time a write sets
 * itself is kept, and raw SQL runs as written.
 */
export function timestamps(): TimestampColumns
{
    return {
        createdAt: timestamptz(3).default(now()),
        updatedAt: timestamptz(3).default(now()),
    };
}
