import { Auth } from 'voltis/auth';
import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import { Router } from 'voltis/http';
import { users } from '@modules/Users/Infrastructure/Persistence/Schema/UsersTable';
import { registerUsersRoutes } from '@modules/Users/Interface/Routes/users.routes';

/**
 * The module that owns the app's users: their table, what the framework
 * is told about it, and the routes that sign a user up, in and out.
 *
 * The framework cannot find the users table by itself, since the table
 * is this app's own code, so this module names it, once, as it boots.
 * From then on the web group's middleware loads the signed-in user of
 * each request, and Auth creates, deletes and finds users through that
 * table.
 *
 * The routes need a database with the users table and the session
 * table installed: `bun voltis auth:install-tables`, then the two name
 * columns the command lists, and `bun voltis session:install-table`.
 */
export class UsersModule extends Module
{
    public static readonly displayName: string = 'UsersModule';

    public register(_container: ServiceContainer): void
    {
        // Nothing to bind: the controllers use the framework's own Auth.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        Auth.configure({ users });

        const router = await container.resolve(Router);
        registerUsersRoutes(router);
    }
}
