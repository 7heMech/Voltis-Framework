/** What `auth:install-tables` did. Each table is named with its schema. */
export type AuthTableInstallReport = {
    /** The tables the install created. */
    readonly createdTables: readonly string[];

    /** The tables that were already installed, which it left as they were. */
    readonly existingTables: readonly string[];

    /** The users table. */
    readonly usersTableName: string;

    /**
     * The columns the users table's declaration names that the table in
     * the database does not have. The install creates the framework's
     * columns only, so these are the app's own, still to be added.
     */
    readonly declaredColumnsNotInDatabase: readonly string[];
};
