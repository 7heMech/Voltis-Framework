// Composed over `queue-live-app` as `modules/AuthProbe/Infrastructure/Persistence/Schema/UsersTable.ts`.
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";

// The users table with a `bigint` key and no soft deletes, for the cases
// that install auth's tables for each shape of users table. It is
// `TestUsersTable.bigint` itself: the framework's columns, two of the
// app's own and the timestamps.
export const users = TestUsersTable.bigint;
