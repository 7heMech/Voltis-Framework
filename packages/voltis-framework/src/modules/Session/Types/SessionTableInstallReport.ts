/**
 * What `session:install-table` did: created the table in `schemaName`, or found it
 * already installed there.
 */
export type SessionTableInstallReport = {
    readonly tableName: string;
    readonly schemaName: string;
    readonly outcome: "created" | "already-installed";
};
