import type { ConnectionTargetResolution } from "@voltis/modules/Database/Types/ConnectionTargetResolution";
import type { DriverConnection } from "@voltis/modules/Database/Drivers/DriverConnection";
import type { ResolvedConnectionTarget } from "@voltis/modules/Database/Types/ResolvedConnectionTarget";

/**
 * The module's entire coupling to any driver library. A driver turns
 * connection config into targets and targets into live single
 * connections — nothing more: NO pooling, NO retries, NO healing,
 * ever. Eviction and replacement of dead connections is the pool's
 * job alone, at checkout boundaries it controls.
 *
 * `PostgresDriver` is the sole implementation; MySQL support means an
 * implementation of these two interfaces plus a `SqlDialect`, and
 * nothing above the driver layer changes.
 */
export interface DatabaseDriver
{
    /**
     * Resolve one side's merged configuration into a connectable
     * target. Driver-specific because the URL scheme, field defaults,
     * and TLS vocabulary belong to the engine.
     */
    resolveTarget(resolution: ConnectionTargetResolution): ResolvedConnectionTarget;

    /** Open ONE physical connection, with the session fully established. */
    connect(target: ResolvedConnectionTarget): Promise<DriverConnection>;
}
