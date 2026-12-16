// Composed over `minimal-app` as `modules/Accounts/AccountsModule.ts`.
import { LoadAuthenticatedUserMiddleware } from "#voltis/modules/Auth/Middleware/LoadAuthenticatedUserMiddleware";
import { RequireAuthenticatedUserMiddleware } from "#voltis/modules/Auth/Middleware/RequireAuthenticatedUserMiddleware";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { HttpGroup } from "#voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";
import type { MiddlewareRegistrationContext } from "#voltis/modules/Http/Middleware/Types/MiddlewareRegistrationContext";
import { Router } from "#voltis/modules/Http/Routing/Router";
import { SessionMiddleware } from "#voltis/modules/Session/Middleware/SessionMiddleware";
import { VerifyCsrfTokenMiddleware } from "#voltis/modules/Session/Middleware/VerifyCsrfTokenMiddleware";
import { Module } from "#voltis/modules/System/ModuleRegistry/Module";
import { registerAccountsRoutes } from "./Interface/Routes/accounts.routes";

/**
 * The module that declares the web group and the auth group as the
 * shipped template does, and registers routes in them: the web group
 * holds the session, the CSRF check and the loader of the signed-in
 * user, and the auth group holds the check that refuses a guest. It
 * does not configure auth itself, so a suite can compose it with or
 * without the `Users` module, which does.
 */
export class AccountsModule extends Module
{
    public register(_container: ServiceContainer): void
    {
        // Nothing to bind: the routes are plain functions.
    }

    public override middleware({ group }: MiddlewareRegistrationContext): void
    {
        group.add(HttpGroup.Web, [SessionMiddleware, VerifyCsrfTokenMiddleware, LoadAuthenticatedUserMiddleware]);
        group.add(HttpGroup.Auth, [RequireAuthenticatedUserMiddleware]);
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        registerAccountsRoutes(await container.resolve(Router));
    }
}
