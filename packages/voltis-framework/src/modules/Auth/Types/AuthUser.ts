import type { DeclaredUsersTable } from "@voltis/modules/Auth/Types/DeclaredUsersTable";
import type { UsersTableNotDeclared } from "@voltis/modules/Auth/Types/UsersTableNotDeclared";

/**
 * A user as the framework hands one out: the app's own users row,
 * read-only, without the password hash and the sessions-invalidated
 * stamp. `context.user`, `Auth.createUser()` and the finders all answer
 * this type.
 */
export type AuthUser = [DeclaredUsersTable] extends [never]
    ? UsersTableNotDeclared
    : DeclaredUsersTable extends { readonly $row: infer RowType }
        ? Readonly<Omit<RowType, "passwordHash" | "sessionsInvalidatedStamp">>
        : never;
