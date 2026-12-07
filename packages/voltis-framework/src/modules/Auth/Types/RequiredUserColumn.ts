/**
 * One of the framework's columns as `userColumns()` declares it, for the
 * check `Auth.configure()` makes of a table.
 */
export type RequiredUserColumn = {
    /** The column's property in the table's declaration. */
    readonly propertyName: string;

    /** The SQL types the column may have. */
    readonly sqlTypes: readonly string[];

    readonly isNullable: boolean;
};
