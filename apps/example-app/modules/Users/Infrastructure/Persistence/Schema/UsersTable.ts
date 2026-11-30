import { userColumns } from 'voltis/auth';
import { table, text, timestamps } from 'voltis/database';

/**
 * The app's users table. The framework reads and writes a user through
 * it: UsersModule names it with Auth.configure().
 *
 * `bun voltis auth:install-tables` creates the table in the database
 * with the framework's columns and the two timestamps. A column of
 * your own, such as the two names here, you add to the database
 * yourself, and the command names each one the table still lacks.
 */
export const users = table('users', {
    // The framework's columns: id, email, passwordHash, emailVerifiedAt
    // and sessionsInvalidatedCount. userColumns({ id: 'uuid' }) gives the
    // table a uuid key, with session.userIdType set to 'uuid' to match.
    ...userColumns(),

    // The app's own columns. Add, rename or remove them as the app needs.
    firstName: text(),
    lastName: text(),

    ...timestamps(),
}, { timestamps: true });

// What types every user the framework hands back to this table's own
// columns: context.user, Auth.createUser()'s input and the finders.
declare module 'voltis/auth'
{
    interface AuthTypes
    {
        users: typeof users;
    }
}
