import type { AuthColumnsOfRow } from "@voltis/modules/Auth/Types/AuthColumnsOfRow";
import type { DeclaredUsersTable } from "@voltis/modules/Auth/Types/DeclaredUsersTable";
import type { UsersTableLacksAuthColumns } from "@voltis/modules/Auth/Types/UsersTableLacksAuthColumns";
import type { UsersTableNotDeclared } from "@voltis/modules/Auth/Types/UsersTableNotDeclared";

/** The auth columns a row type lacks, or holds with another type. */
type UnusableAuthColumnsOf<RowType> = {
    [ColumnName in keyof AuthColumnsOfRow]: ColumnName extends keyof RowType
        ? RowType[ColumnName] extends AuthColumnsOfRow[ColumnName] ? never : ColumnName
        : ColumnName;
}[keyof AuthColumnsOfRow];

/**
 * The table `Auth.configure()` takes: the one the app added to
 * `AuthTypes`, when its rows carry every auth column. Otherwise a type
 * no table is assignable to, whose name says what to fix.
 */
export type ConfigurableUsersTable = [DeclaredUsersTable] extends [never]
    ? UsersTableNotDeclared
    : DeclaredUsersTable extends { readonly $row: infer RowType }
        ? [UnusableAuthColumnsOf<RowType>] extends [never]
            ? DeclaredUsersTable
            : UsersTableLacksAuthColumns<UnusableAuthColumnsOf<RowType>>
        : UsersTableNotDeclared;
