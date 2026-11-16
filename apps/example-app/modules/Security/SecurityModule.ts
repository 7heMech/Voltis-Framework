import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import { Router } from 'voltis/http';
import { registerSecurityRoutes } from '@modules/Security/Interface/Routes/security.routes';

/**
 * Showcase module for the framework's default security response headers —
 * the stamped defaults, the per-route `.withoutSecurityHeaders()` opt-out,
 * and the set-if-absent handler override — and for the session, under
 * `/security/session`.
 *
 * It is deliberately Interface-only: it has no domain of its own and exists
 * purely to demonstrate the header surface and the session. The headers
 * are configured in `config/http.ts` (`securityHeaders`) and the session
 * in `config/session.ts`; see `Interface/Controllers/` for the worked
 * examples, and `Interface/Session/` for the values the session demo keeps.
 */
export class SecurityModule extends Module
{
    public static readonly displayName: string = 'SecurityModule';

    public register(_container: ServiceContainer): void
    {
        // Nothing to bind: the header routes demonstrate what the framework
        // stamps at finalisation, and the session demo injects the
        // framework's own SessionManager.
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const router = await container.resolve(Router);
        registerSecurityRoutes(router);
    }
}
