/** What `truncate(table, options)` takes — the option names are the Postgres keywords. */
export type TruncateOptions = {
    /** `RESTART IDENTITY`: reset the table's sequences. */
    readonly restartIdentity?: boolean;

    /** `CASCADE`: truncate every table with a foreign key to this one, too. */
    readonly cascade?: boolean;
};
