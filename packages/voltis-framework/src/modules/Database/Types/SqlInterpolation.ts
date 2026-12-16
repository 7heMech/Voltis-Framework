import type { DatabaseRow } from "#voltis/modules/Database/Types/DatabaseRow";
import type { DatabaseValue } from "#voltis/modules/Database/Types/DatabaseValue";
import type { IdentifierFragment } from "#voltis/modules/Database/Sql/IdentifierFragment";
import type { PendingQuery } from "#voltis/modules/Database/Sql/PendingQuery";
import type { SqlFragment } from "#voltis/modules/Database/Sql/SqlFragment";
import type { SqlSpliceable } from "#voltis/modules/Database/Sql/SpliceProtocol";

/**
 * Everything a `${...}` in a tagged SQL template may hold. A plain
 * `DatabaseValue` becomes a bound parameter — the only route a value
 * takes to the server. Exactly four deliberate, framework-owned paths
 * lead from an interpolation to SQL TEXT, and there is no fifth:
 *
 *   - an `IdentifierFragment` escapes as an identifier;
 *   - a nested `SqlFragment` splices its text inline, its binds
 *     renumbered into the shared sequence;
 *   - an unconsumed `PendingQuery` splices its source fragment the same
 *     way, without executing;
 *   - a `SqlSpliceable` — an expression, a table reference, a column
 *     set, a select builder — writes itself through the symbol-keyed
 *     splice protocol (`Sql/SpliceProtocol.ts`), which no data can
 *     carry.
 */
export type SqlInterpolation =
    | DatabaseValue
    | SqlFragment
    | PendingQuery<DatabaseRow>
    | IdentifierFragment
    | SqlSpliceable;
