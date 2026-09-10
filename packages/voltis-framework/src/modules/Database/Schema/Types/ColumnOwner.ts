/**
 * The declared table a column belongs to — its name and the schema it
 * was declared under, never the query-local alias. What a column's
 * cipher purpose is derived from, so the same column in two schemas is
 * two different columns to the Encryption module.
 */
export type ColumnOwner = {
    readonly schemaName: string | null;
    readonly tableName: string;
};
