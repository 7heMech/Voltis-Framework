import type { ResolvedConnectionTarget } from "#voltis/modules/Database/Types/ResolvedConnectionTarget";

/**
 * Where one connection opened outside the pools connects, and with which
 * driver, as plain data so it can cross to a worker thread. `driverName`
 * names the driver `StandaloneConnection` builds there, since a driver
 * object cannot cross.
 *
 * `target` holds the live password: never log or stringify one.
 */
export type StandaloneConnectionTarget = {
    readonly driverName: "postgres";
    readonly target: ResolvedConnectionTarget;
};
