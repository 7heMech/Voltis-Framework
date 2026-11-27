/**
 * What `queue:install-tables` did: the tables it created and those already
 * installed, each named with its schema (`app.jobs`).
 */
export type QueueTableInstallReport = {
    readonly createdTables: readonly string[];
    readonly existingTables: readonly string[];
};
