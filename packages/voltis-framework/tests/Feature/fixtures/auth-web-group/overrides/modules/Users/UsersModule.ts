// Composed over `minimal-app` as `modules/Users/UsersModule.ts`.
import { Auth } from "#voltis/modules/Auth/Auth";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { Module } from "#voltis/modules/System/ModuleRegistry/Module";
import { TestUsersTable } from "#voltis/modules/Testing/Internal/Auth/TestUsersTable";
import { users } from "./Infrastructure/Persistence/Schema/UsersTable";

/**
 * The module that declares the app's users table, and so names it to
 * the framework with `Auth.configure()` in its `boot()`, where the call
 * belongs. It names no mail classes and no rule for signing in as
 * another user, since the app sends no auth email and signs nobody in.
 */
export class UsersModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Nothing to bind: the module only names its users table.
    }

    public override boot(_container: ServiceContainer): void
    {
        Auth.configure({ users: TestUsersTable.forAuthConfigure(users) });
    }
}
