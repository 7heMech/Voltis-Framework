import { now } from "@voltis/modules/Database/Query/Helpers/now";
import { timestamptz } from "@voltis/modules/Database/Schema/Helpers/timestamptz";
import type { TimestampColumns } from "@voltis/modules/Database/Schema/Types/TimestampColumns";

/**
 * The conventional audit pair, spread into a column map —
 * `...timestamps()`: `createdAt` and `updatedAt` as `timestamptz(3)`
 * defaulted to `now()`, so both are optional in an insert. Fresh
 * declarations per call: two tables never share one column object.
 * Nothing updates `updatedAt` on an update — that is the caller's, or
 * a trigger's, to do.
 */
export function timestamps(): TimestampColumns
{
    return {
        createdAt: timestamptz(3).default(now()),
        updatedAt: timestamptz(3).default(now()),
    };
}
