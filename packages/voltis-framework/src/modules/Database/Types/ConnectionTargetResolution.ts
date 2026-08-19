import type { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import type { ConnectionSideConfig } from "@voltis/modules/Database/Config/DatabaseConfig";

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
};
