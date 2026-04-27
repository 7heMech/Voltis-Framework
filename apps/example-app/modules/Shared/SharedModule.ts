import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import type { MiddlewareRegistrationContext } from 'voltis/http';
import { HttpGroup } from 'voltis/http';
import { WebMiddleware } from '@modules/Shared/Interface/Middleware/WebMiddleware';
import { ApiMiddleware } from '@modules/Shared/Interface/Middleware/ApiMiddleware';

export class SharedModule extends Module
{
    public register(_container: ServiceContainer): void {}

    public override middleware({ group }: MiddlewareRegistrationContext): void
    {
        group.add(HttpGroup.Web, [WebMiddleware]);
        group.add(HttpGroup.Api, [ApiMiddleware]);
    }
}
