import type { ConnectionSide } from "#voltis/modules/Database/Types/ConnectionSide";
import type { ConnectionSideConfig } from "#voltis/modules/Database/Config/DatabaseConfig";

/**
 * The input to `DatabaseDriver.resolveTarget(...)`: one side of one
 * connection entry, ready to resolve. The caller has already merged
 * the entry's base fields with the side's overrides and — for a read
 * side with several replica `hosts` — chosen the single host this
 * resolution targets, so `configuration` is plain and unambiguous by
 * the time a driver sees it.
 */
export type ConnectionTargetResolution = {
    readonly connectionName: string;
    readonly side: ConnectionSide;

    /** Fully merged side configuration with a single host decided. */
    readonly configuration: ConnectionSideConfig;

    /**
     * Used when the configuration sets no `applicationName` — the
     * app's own name, so `pg_stat_activity` stays readable without
     * any tuning.
     */
    readonly fallbackApplicationName: string;

    /**
     * Driver-level cap on establishing the physical connection this
     * resolution leads to, in milliseconds. Callers that will really
     * connect state the deadline they are already enforcing — the
     * pool passes its `acquireTimeoutMs`, the boot checker its probe
     * timeout — so a stalled TCP/TLS/auth handshake self-terminates
     * inside the same window instead of running on to the OS connect
     * timeout in the background. Omitted only where no socket is ever
     * opened (the boot-time config dry-run).
     */
    readonly connectTimeoutMs?: number;
};
