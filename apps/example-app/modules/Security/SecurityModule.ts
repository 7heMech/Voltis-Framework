import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import { Router } from 'voltis/http';
import { registerSecurityRoutes } from '@modules/Security/Interface/Routes/security.routes';

/**
 * Showcase module for the framework's default security response headers —
 * the stamped defaults, the per-route `.withoutSecurityHeaders()` opt-out,
 * and the set-if-absent handler override.
 *
 * It is deliberately Interface-only: it has no domain of its own and exists
 * purely to demonstrate the header surface. The headers themselves are
 * configured in `config/http.ts` (`securityHeaders`); see
 * `Interface/Controllers/SecurityHeadersController.ts` for the worked
 * examples.
 */
export class SecurityModule extends Module
{
    public static readonly displayName: string = 'SecurityModule';

    public register(_container: ServiceContainer): void
    {
        // Nothing to bind: the routes only demonstrate response headers the
        // framework stamps at finalisation.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const router = await container.resolve(Router);
        registerSecurityRoutes(router);
    }
}
