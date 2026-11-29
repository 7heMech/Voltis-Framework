import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import type { MiddlewareRegistrationContext } from 'voltis/http';
import { HttpGroup, Router } from 'voltis/http';
import { SessionMiddleware, VerifyCsrfTokenMiddleware } from 'voltis/session';
import { AuthMiddleware } from '@shared/Interface/Middleware/AuthMiddleware';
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
        // app's own pages sent it, with the session's token.
        group.add(HttpGroup.Web,  [SessionMiddleware, VerifyCsrfTokenMiddleware]);

        // The API group is for routes another program calls, with no
        // session and so no CSRF check. It holds nothing yet.
        group.add(HttpGroup.Api,  []);
        group.add(HttpGroup.Auth, [AuthMiddleware]);
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const router = await container.resolve(Router);
        registerShellRoutes(router);
    }
}
