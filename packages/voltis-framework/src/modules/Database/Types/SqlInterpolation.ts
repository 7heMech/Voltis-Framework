import type { DatabaseRow } from "@voltis/modules/Database/Types/DatabaseRow";
import type { DatabaseValue } from "@voltis/modules/Database/Types/DatabaseValue";
import type { IdentifierFragment } from "@voltis/modules/Database/Sql/IdentifierFragment";
import type { PendingQuery } from "@voltis/modules/Database/Sql/PendingQuery";
import type { SqlFragment } from "@voltis/modules/Database/Sql/SqlFragment";

/**
 * Everything a `${...}` in a tagged SQL template may hold. A plain
 * `DatabaseValue` becomes a bound parameter — the only route a value
 * takes to the server. The structural forms are explicit and
 * deliberate: a nested `SqlFragment` or an unconsumed `PendingQuery`
 * splices its text inline (binds renumbered by the compiler), and an
 * `IdentifierFragment` escapes as an identifier. There is no path
 * from an interpolation to raw SQL text except those.
 */
export type SqlInterpolation =
    | DatabaseValue
    | SqlFragment
    | PendingQuery<DatabaseRow>
    | IdentifierFragment;
