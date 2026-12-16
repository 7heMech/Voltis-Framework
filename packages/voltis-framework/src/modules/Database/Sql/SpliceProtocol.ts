import type { SpliceSink } from "#voltis/modules/Database/Sql/Types/SpliceSink";
import type { SqlDialect } from "#voltis/modules/Database/Sql/SqlDialect";

/**
 * The splice protocol: how a value the SQL layer does not know by class
 * — an expression, a table reference, a column set, a select builder —
 * writes itself into a statement under construction. `FragmentSplicer`
 * calls `[SPLICE_INTO]` on any interpolation carrying it, handing over
 * the shared sink (so binds keep one numbering) and the dialect (so
 * identifiers escape the engine's way).
 *
 * A `Symbol.for` key, deliberately: the framework bundle and a
 * dynamically-imported workspace copy must agree on one key, and a
 * symbol-keyed method cannot arrive in DATA — no JSON body, no parsed
 * value, no row can carry it — so implementing the protocol is a
 * developer's deliberate act, like calling `unsafeRaw`. That is what
 * makes this the fourth deliberate path from an interpolation to SQL
 * text (beside identifiers, nested fragments and unconsumed handles)
 * without touching the security contract: injection is about values,
 * and every value still binds.
 */
export const SPLICE_INTO: unique symbol = Symbol.for("voltis.framework.SpliceProtocol.spliceInto");

export interface SqlSpliceable
{
    [SPLICE_INTO](sink: SpliceSink, dialect: SqlDialect): void;
}
