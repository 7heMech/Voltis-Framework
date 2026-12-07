import type { Router } from 'voltis/http';
import { HttpGroup } from 'voltis/http';
import { SecurityHeadersController } from '@modules/Security/Interface/Controllers/SecurityHeadersController';
import { SessionDemoController } from '@modules/Security/Interface/Controllers/SessionDemoController';

/**
 * Routes showcasing the default security response headers: the stamped
 * defaults, the per-route `.withoutSecurityHeaders()` opt-out, and the
 * set-if-absent handler override. `curl -i` each route — the demonstration
 * is in the response headers, not the bodies.
 *
 * And the session, under `/security/session`: values, flash data, a
 * redirect back, and the signed-in user's devices.
 */
export function registerSecurityRoutes(router: Router): void
{
    router.group({ prefix: '/security', middleware: [HttpGroup.Web] }, (group) =>
    {
        // The defaults, stamped at finalisation.
        group.get('/', SecurityHeadersController.index).name('security.index');

        // Full per-route opt-out — for responses whose complete header surface
        // a downstream system owns. A framing problem wants a narrower tool
        // (override X-Frame-Options per response, or CSP frame-ancestors),
        // never the whole set dropped.
        group.get('/bare', SecurityHeadersController.bare)
            .name('security.bare')
            .withoutSecurityHeaders();

        // Handler override: set-if-absent means the handler's value wins.
        group.get('/override', SecurityHeadersController.override).name('security.override');

        // The session. HttpGroup.Web starts it, so every route here can use
        // context.session. These need a database with the session table.
        group.get('/session', SessionDemoController.show).name('security.session');
        group.post('/session/notice', SessionDemoController.flashNotice).name('security.session.notice');
    });

    // A user's devices are their own, so these need a signed-in user:
    // the auth group beside the web group. Sign in first, through
    // POST /action/users/sign-in.
    router.group({ prefix: '/security', middleware: [HttpGroup.Web, HttpGroup.Auth] }, (group) =>
    {
        group.get('/session/devices', SessionDemoController.devices).name('security.session.devices');
        group.post('/session/devices/revoke-others', SessionDemoController.revokeOtherDevices)
            .name('security.session.devices.revoke-others');
        group.post('/session/devices/:session/revoke', SessionDemoController.revokeDevice)
            .name('security.session.devices.revoke');
    });
}
