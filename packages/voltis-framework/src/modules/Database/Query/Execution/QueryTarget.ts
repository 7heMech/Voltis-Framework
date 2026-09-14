import type { CompiledStatement } from "@voltis/modules/Database/Types/CompiledStatement";
import type { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import type { DriverQueryResult } from "@voltis/modules/Database/Types/DriverQueryResult";
import type { ResolvedStreamOptions } from "@voltis/modules/Database/Query/Execution/Types/ResolvedStreamOptions";
import type { StreamConnectionLease } from "@voltis/modules/Database/Query/Execution/Types/StreamConnectionLease";

/**
 * What a builder executes against — the one contract behind
 * `db().from(...)`, `db('replica').from(...)` and `trx.from(...)`:
 * the routed connection (an ambient transaction first, then the
 * router) and the transaction session are two implementations of it,
 * so a builder is one code path with different targets and never
 * sees a pool or a driver.
 *
 * `naturalSide` is the nature the builder declares from the statement
 * node it built — a write kind or a data-modifying `with` member
 * writes, everything else reads — so routing never sniffs SQL text;
 * the target applies the routing priority above it exactly as the raw
 * verbs do, and a lock the compiled statement carries is the target's
 * to refuse outside a transaction.
 */
export interface QueryTarget
{
    readonly connectionName: string;

    execute(statement: CompiledStatement, naturalSide: ConnectionSide): Promise<DriverQueryResult>;

    /**
     * The connection a stream will hold, as a lease the stream draws
     * on at its FIRST PULL — nothing is acquired here. The target
     * decides which kind of lease the stream gets, because that is the
     * same decision it makes for a statement: a transaction's session
     * lends its own connection and serialises the cursor's work on its
     * queue; outside one, a pooled connection is acquired for the
     * stream's lifetime and returned when it ends — on the side
     * `naturalSide` resolves to at that pull, under the same priority
     * as `execute`.
     */
    openStream(statement: CompiledStatement, naturalSide: ConnectionSide, options: ResolvedStreamOptions): StreamConnectionLease;
}
