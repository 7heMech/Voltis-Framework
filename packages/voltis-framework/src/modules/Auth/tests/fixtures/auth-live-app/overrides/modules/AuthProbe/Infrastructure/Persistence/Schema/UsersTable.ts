// Composed over `queue-live-app` as `modules/AuthProbe/Infrastructure/Persistence/Schema/UsersTable.ts`.
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";

/**
 * The live fixture app's users table: the framework's columns, two of
 * the app's own, timestamps and soft deletes, as both shipped apps
 * declare theirs. It is `TestUsersTable.withSoftDeletes` itself, so a
 * case reads a user this app hands back with `TestUsersTable.rowOf()`.
 */
export const users = TestUsersTable.withSoftDeletes;
