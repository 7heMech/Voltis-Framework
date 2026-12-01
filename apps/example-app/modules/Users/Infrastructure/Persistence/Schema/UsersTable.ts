import { userColumns } from 'voltis/auth';
import { softDeletes, table, text, timestamps } from 'voltis/database';

/**
 * The app's users table. The framework reads and writes a user through
 * it: UsersModule names it with Auth.configure().
 *
 * `bun voltis auth:install-tables` creates the table in the database
 * with the framework's columns, the two timestamps and deleted_at. A
 * column of your own, such as the two names here, you add to the
 * database yourself, and the command names each one the table still
 * lacks.
 */
export const users = table('users', {
    /**
     * The framework's columns: id, email, passwordHash, emailVerifiedAt
     * and sessionsInvalidatedCount. userColumns({ id: 'uuid' }) gives the
     * table a uuid key, with session.userIdType set to 'uuid' to match.
     */
    ...userColumns(),

    // The app's own columns. Add, rename or remove them as the app needs.
    firstName: text(),
    lastName: text(),

    ...timestamps(),

    /**
     * With this column and the softDeletes option below,
     * Auth.deleteUser() retires a user's row and keeps it: the user can
     * no longer sign in, and their address stays taken.
     * Auth.deleteUser(id, { hardDelete: true }) deletes the row for
     * good. Take both out to have every delete remove the row.
     */
    ...softDeletes(),
}, { timestamps: true, softDeletes: true });

/**
 * What types every user the framework hands back to this table's own
 * columns: context.user, Auth.createUser()'s input and the finders.
 */
declare module 'voltis/auth'
{
    interface AuthTypes
    {
        users: typeof users;
    }
}
