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
 * `naturalSide` is the builder's DECLARED nature — a select reads, a
 * locking select and every write write — so routing never sniffs
 * SQL; the target applies the routing priority above it exactly as
 * the raw verbs do.
 */
export interface QueryTarget
{
    readonly connectionName: string;

    /**
     * Whether a statement issued now would run inside a transaction on
     * this target: always on a session; on the routed connection, the
     * ambient check at the moment of asking — what a locking select
     * consults before any socket is touched.
     */
    readonly isTransaction: boolean;

    execute(statement: CompiledStatement, naturalSide: ConnectionSide): Promise<DriverQueryResult>;
}
