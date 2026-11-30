import { Auth } from 'voltis/auth';
import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import { users } from '@modules/Users/Infrastructure/Persistence/Schema/UsersTable';

/**
 * The module that owns the app's users: their table, and what the
 * framework is told about it.
 *
 * The framework cannot find the users table by itself, since the table
 * is this app's own code, so this module names it, once, as it boots.
 * From then on the web group's middleware loads the signed-in user of
 * each request, and Auth creates, deletes and finds users through that
 * table.
 */
export class UsersModule extends Module
{
    public static readonly displayName: string = 'UsersModule';

    public register(_container: ServiceContainer): void
    {
        // Nothing to bind yet.
    }

    public override boot(_container: ServiceContainer): void
    {
        Auth.configure({ users });
    }
}
