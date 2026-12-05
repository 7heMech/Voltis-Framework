// Composed over `minimal-app` as `modules/Users/Infrastructure/Persistence/Schema/UsersTable.ts`.
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";

/**
 * The app's users table: the framework's columns and two of the app's
 * own, with a `bigint` key, as the session's default user id type
 * expects. The app has no database, so nothing reads it: it is there
 * for `Auth.configure()` to take.
 */
export const users = TestUsersTable.bigint;
