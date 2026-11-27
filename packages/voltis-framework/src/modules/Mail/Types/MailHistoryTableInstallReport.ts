/**
 * What `mail:install-table` did: created the table in `schemaName`, or found it
 * already installed there.
 */
export type MailHistoryTableInstallReport = {
    readonly tableName: string;
    readonly schemaName: string;
    readonly outcome: "created" | "already-installed";
};
