import type { DeclaredUsersTable } from "@voltis/modules/Auth/Types/DeclaredUsersTable";
import type { UsersTableNotDeclared } from "@voltis/modules/Auth/Types/UsersTableNotDeclared";

/**
 * What `Auth.createUser()` takes: the users table's own insert shape,
 * with `password` in place of `passwordHash`, and without the columns
 * only the framework sets (`id`, `emailVerifiedAt` and
 * `sessionsInvalidatedStamp`). The password may be left out, for an
 * account someone else makes for a person.
 */
export type NewUser = [DeclaredUsersTable] extends [never]
    ? UsersTableNotDeclared
    : DeclaredUsersTable extends { readonly $insert: infer InsertType }
        ? Omit<InsertType, "id" | "passwordHash" | "emailVerifiedAt" | "sessionsInvalidatedStamp"> & { readonly password?: string }
        : never;
