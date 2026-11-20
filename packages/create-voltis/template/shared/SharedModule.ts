import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import type { MiddlewareRegistrationContext } from 'voltis/http';
import { HttpGroup, Router } from 'voltis/http';
import { SessionMiddleware } from 'voltis/session';
import { WebMiddleware }  from '@shared/Interface/Middleware/WebMiddleware';
import { ApiMiddleware }  from '@shared/Interface/Middleware/ApiMiddleware';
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
        // The session starts first, so the web middleware after it, and
        // every route in the group, can read context.session.
        group.add(HttpGroup.Web,  [SessionMiddleware, WebMiddleware]);
        group.add(HttpGroup.Api,  [ApiMiddleware]);
        group.add(HttpGroup.Auth, [AuthMiddleware]);
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const router = await container.resolve(Router);
        registerShellRoutes(router);
    }
}
