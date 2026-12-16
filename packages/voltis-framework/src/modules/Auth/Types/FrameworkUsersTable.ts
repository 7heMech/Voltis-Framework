import type { UserColumns } from "#voltis/modules/Auth/Types/UserColumns";
import type { Table } from "#voltis/modules/Database/Schema/Types/Table";

/**
 * The app's users table as the Auth module's own statements see it: the
 * framework's columns, typed, and nothing of the app's. The object
 * behind it is the app's whole table, so a read that takes every column
 * returns the app's columns too. The key is typed as the bigint kind
 * here whichever kind the table has: the column object that binds a
 * value is the table's own, so a uuid key is bound as a uuid.
 */
export type FrameworkUsersTable = Table<string, UserColumns<"bigint">>;
