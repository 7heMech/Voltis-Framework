// Composed over `queue-live-app` as `modules/AuthProbe/Infrastructure/Persistence/Schema/UsersTable.ts`.
import { TestUsersTable } from "@voltis/modules/Testing/Internal/Auth/TestUsersTable";

// The users table with a uuid key, for the cases that install auth's
// tables for each shape of users table. It is `TestUsersTable.uuid`
// itself: the framework's columns, two of the app's own and the
// timestamps. It is composed with `session-uuid-user-ids.ts`, since a
// session keeps its user's id in a column of the key's type.
export const users = TestUsersTable.uuid;
