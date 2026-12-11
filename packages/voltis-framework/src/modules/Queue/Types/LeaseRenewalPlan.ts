import type { StandaloneConnectionTarget } from "#voltis/modules/Database/Types/StandaloneConnectionTarget";

/**
 * How the database driver's lease thread renews a lease: one compiled
 * statement it runs again for each renewal, over a connection of its own,
 * with the job, the worker, the new expiry and the time of the renewal bound
 * at the positions named here. The statement renews only a lease that has
 * not lapsed by the time of the renewal.
 *
 * The connection target holds the live password, and travels only inside
 * the process, to the thread.
 */
export type DatabaseLeaseRenewalPlan = {
    readonly driver: "database";
    readonly connection: StandaloneConnectionTarget;
    readonly statementText: string;
    readonly parameterCount: number;
    readonly jobIdParameterIndex: number;
    readonly workerIdParameterIndex: number;
    readonly reservedUntilParameterIndex: number;
    readonly renewedAtParameterIndex: number;
};

/**
 * What a worker's lease thread needs to renew its jobs' leases, as plain
 * data so it can cross to the thread, one shape per driver.
 */
export type LeaseRenewalPlan = DatabaseLeaseRenewalPlan;
