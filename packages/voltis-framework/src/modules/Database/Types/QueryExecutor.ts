import type { CompiledStatement } from "#voltis/modules/Database/Types/CompiledStatement";
import type { DriverQueryResult } from "#voltis/modules/Database/Types/DriverQueryResult";

/**
 * The execution seam a `PendingQuery` runs through. The connection
 * layer injects one of these when it creates the handle; the executor
 * carries the routing decision (read/write side, sticky) and pool
 * acquisition, so the Sql layer itself stays pure and I/O-free — a
 * stubbed executor exercises the whole layer with zero sockets.
 */
export type QueryExecutor = (statement: CompiledStatement) => Promise<DriverQueryResult>;
