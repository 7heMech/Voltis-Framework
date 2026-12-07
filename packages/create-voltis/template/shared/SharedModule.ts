import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import type { MiddlewareRegistrationContext } from 'voltis/http';
import { HttpGroup, Router } from 'voltis/http';
import { LoadAuthenticatedUserMiddleware, RequireAuthenticatedUserMiddleware } from 'voltis/auth';
import { SessionMiddleware, VerifyCsrfTokenMiddleware } from 'voltis/session';
import { registerCsrfTokenRoutes } from '@shared/Interface/Routes/csrf.routes';
import { registerShellRoutes } from '@shared/Interface/Routes/shell.routes';

export class SharedModule extends Module
{
    public static readonly displayName: string = 'SharedModule';

    public register(container: ServiceContainer): void
    {
        void container;
    }

    public override middleware({ group }: MiddlewareRegistrationContext): void
    {
        // The web group is for routes a browser calls with the visitor's
        // session. The session starts first, so every route in the group
        // can read context.session. The CSRF check comes after it: a
        // request that would change something passes only when one of the
        // app's own pages sent it, with the session's token. Last, the
        // signed-in user is loaded, so every route in the group can read
        // context.user, which is null for a visitor who is not signed in.
        group.add(HttpGroup.Web,  [SessionMiddleware, VerifyCsrfTokenMiddleware, LoadAuthenticatedUserMiddleware]);

        // The API group is for routes another program calls, with no
        // session and so no CSRF check. It holds nothing yet.
        group.add(HttpGroup.Api,  []);

        // The auth group is for routes that need a signed-in user. It
        // refuses a visitor who is not signed in, and does nothing else,
        // so it goes beside the web group, never in its place:
        // [HttpGroup.Web, HttpGroup.Auth].
        group.add(HttpGroup.Auth, [RequireAuthenticatedUserMiddleware]);
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const router = await container.resolve(Router);
        registerCsrfTokenRoutes(router);
        registerShellRoutes(router);
    }
}
