/** What `session:install-table` did: created the table, or found it already there. */
export type SessionTableInstallReport = {
    readonly tableName: string;
    readonly outcome: "created" | "already-installed";
};
