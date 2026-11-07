/**
 * What `queue:install` did: the tables it created, and those already there.
 */
export type QueueInstallReport = {
    readonly createdTables: readonly string[];
    readonly existingTables: readonly string[];
};
