import type { AuthTypes } from "#voltis/modules/Auth/Types/AuthTypes";

/** The users table the app added to `AuthTypes`, or `never` when it added none. */
export type DeclaredUsersTable = AuthTypes extends { users: infer UsersTable } ? UsersTable : never;
