import { now } from "@voltis/modules/Database/Query/Helpers/now";
import { timestamptz } from "@voltis/modules/Database/Schema/Helpers/timestamptz";
import type { TimestampColumns } from "@voltis/modules/Database/Schema/Types/TimestampColumns";

/**
 * The conventional audit pair, spread into a column map —
 * `...timestamps()`: `createdAt` and `updatedAt` as `timestamptz(3)`
 * defaulted to `now()`, so both are optional in an insert. Fresh
 * declarations per call: two tables never share one column object.
 * A repository declaring `timestamps = true` stamps both on an insert
 * and `updatedAt` on every update that changes the row; a builder
 * `update()` stamps nothing, so its `set()` writes `updatedAt` itself.
 */
export function timestamps(): TimestampColumns
{
    return {
        createdAt: timestamptz(3).default(now()),
        updatedAt: timestamptz(3).default(now()),
    };
}
