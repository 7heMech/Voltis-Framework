/** How a refusal names the module a table belongs to, and what a developer can do about the table. */
export type TableOwnerDescription = {
    /** Who uses the table, as a sentence names it: `the mail history`, `queue connection 'database'`. */
    readonly owner: string;

    /** The command that installs the table: `bun voltis mail:install-table`. */
    readonly installCommand: string;

    /** The setting that names the table: `mail.history.table`. */
    readonly tableSetting: string;

    /** What dropping the table costs, as a clause: `which loses the rows it holds`. */
    readonly dropConsequence: string;
};
