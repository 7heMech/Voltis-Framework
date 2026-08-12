import type { Router } from 'voltis/http';
import { HttpGroup } from 'voltis/http';
import { SecurityHeadersController } from '@modules/Security/Interface/Controllers/SecurityHeadersController';

/**
 * Routes showcasing the default security response headers: the stamped
 * defaults, the per-route `.withoutSecurityHeaders()` opt-out, and the
 * set-if-absent handler override. `curl -i` each route — the demonstration
 * is in the response headers, not the bodies.
 */
export function registerSecurityRoutes(router: Router): void
{
    router.group({ prefix: '/security', middleware: [HttpGroup.Web] }, (group) =>
    {
        // The defaults, stamped at finalisation.
        group.get('/', SecurityHeadersController.index).name('security.index');

        // Full per-route opt-out — an embeddable-widget shape.
        group.get('/embed', SecurityHeadersController.embed)
            .name('security.embed')
            .withoutSecurityHeaders();

        // Handler override: set-if-absent means the handler's value wins.
        group.get('/override', SecurityHeadersController.override).name('security.override');
    });
}
