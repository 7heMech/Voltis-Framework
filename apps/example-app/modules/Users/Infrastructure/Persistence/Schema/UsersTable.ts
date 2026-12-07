import { userColumns } from 'voltis/auth';
import { boolean, softDeletes, table, text, timestamps } from 'voltis/database';

/**
 * The app's users table. The framework reads and writes a user through
 * it: UsersModule names it with Auth.configure().
 *
 * `bun voltis users:install`, this module's own command, creates the
 * table in the database. It runs the framework's
 * `auth:install-tables`, which creates the table with the
 * framework's columns, the two timestamps and deleted_at, and then
 * adds the columns of your own that are declared here. A column you
 * add later goes into that command too: see InstallUsersCommand.ts.
 */
export const users = table('users', {
    /**
     * The framework's columns: id, email, passwordHash, emailVerifiedAt
     * and sessionsInvalidatedStamp. userColumns({ id: 'uuid' }) gives the
     * table a uuid key, with session.userIdType set to 'uuid' to match.
     */
    ...userColumns(),

    // The app's own columns. Add, rename or remove them as the app needs.
    firstName: text(),
    lastName: text(),

    /**
     * Whether the user is one of the app's admins. RequireAdminMiddleware
     * reads it for an admin-only route, and the rule UsersModule gives
     * Auth.configure() reads it to decide who may sign in as another
     * user. One column is as far as this app goes: the framework has no
     * roles or permissions yet.
     */
    isAdmin: boolean().default(false),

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
