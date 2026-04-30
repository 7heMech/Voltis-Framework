import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import type { MiddlewareRegistrationContext } from 'voltis/http';
import { HttpGroup } from 'voltis/http';
import { WebMiddleware } from '@modules/Shared/Interface/Middleware/WebMiddleware';
import { ApiMiddleware } from '@modules/Shared/Interface/Middleware/ApiMiddleware';
import { AuthMiddleware } from '@modules/Shared/Interface/Middleware/AuthMiddleware';

export class SharedModule extends Module
{
    public register(container: ServiceContainer): void
    {
        void container;
    }

    public override middleware({ group }: MiddlewareRegistrationContext): void
    {
        group.add(HttpGroup.Web,  [WebMiddleware]);
        group.add(HttpGroup.Api,  [ApiMiddleware]);
        group.add(HttpGroup.Auth, [AuthMiddleware]);
    }
}
