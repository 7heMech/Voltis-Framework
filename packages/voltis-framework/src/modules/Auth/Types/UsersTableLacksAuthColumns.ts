/**
 * What `Auth.configure()` asks for in place of a users table that does
 * not carry every auth column with its type. No table is assignable to
 * it, so the call fails to compile, and the error names this type with
 * the columns that are missing or mistyped.
 */
export interface UsersTableLacksAuthColumns<ColumnNames extends string>
{
    readonly "Spread `...userColumns()` into the users table. These auth columns are missing or have another type:": ColumnNames;
}
