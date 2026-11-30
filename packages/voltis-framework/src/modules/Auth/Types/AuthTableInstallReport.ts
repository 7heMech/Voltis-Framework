/** What `auth:install-tables` did for one table. */
export type AuthTableInstallReport = {
    readonly tableName: string;

    /** The schema the table is in. */
    readonly schemaName: string;

    readonly outcome: "created" | "already-installed";

    /**
     * The columns the table's declaration names that the table in the
     * database does not have. The install creates the framework's
     * columns only, so these are the app's own, still to be added.
     */
    readonly declaredColumnsNotInDatabase: readonly string[];
};
