/**
 * What `queue:install-tables` did: the tables it created, and those already
 * there.
 */
export type QueueTableInstallReport = {
    readonly createdTables: readonly string[];
    readonly existingTables: readonly string[];
};
