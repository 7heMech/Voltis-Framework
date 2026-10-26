import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import { Router } from 'voltis/http';
import { registerLinkRoutes } from '@modules/Links/Interface/Routes/links.routes';

/**
 * Showcase module for the framework's outbound-URL surface — named-route URL
 * generation, signed URLs, redirects, route introspection, and the fluent Uri.
 *
 * It is deliberately Interface-only: it has no domain of its own and exists
 * purely to demonstrate how a real app would generate and protect URLs. See
 * `Interface/Controllers/LinkController.ts` for the worked examples.
 */
export class LinksModule extends Module
{
    public static readonly displayName: string = 'LinksModule';

    public register(_container: ServiceContainer): void
    {
        // Nothing to bind: the controller injects the framework's UrlGenerator,
        // which the container resolves automatically (no interface indirection).
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const router = await container.resolve(Router);
        registerLinkRoutes(router);
    }
}
