/** What `mail:install-table` did: created the table, or found it already there. */
export type MailHistoryTableInstallReport = {
    readonly tableName: string;
    readonly outcome: "created" | "already-installed";
};
