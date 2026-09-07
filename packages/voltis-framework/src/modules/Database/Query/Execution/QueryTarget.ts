import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
import type { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import type { DriverQueryResult } from "@voltis/modules/Database/Types/DriverQueryResult";

/**
 * What a builder executes against — the one contract behind
 * `db().from(...)`, `db('replica').from(...)` and `trx.from(...)`:
 * the routed connection (an ambient transaction first, then the
 * router) and the transaction session are two implementations of it,
 * so a builder is one code path with different targets and never
 * sees a pool or a driver.
 *
 * `naturalSide` is the builder's DECLARED nature — a select reads,
 * every write writes — so routing never sniffs SQL; the target applies
 * the routing priority above it exactly as the raw verbs do, and a
 * lock the compiled statement carries is the target's to refuse
 * outside a transaction.
 */
export interface QueryTarget
{
    readonly connectionName: string;

    execute(statement: CompiledStatement, naturalSide: ConnectionSide): Promise<DriverQueryResult>;
}
