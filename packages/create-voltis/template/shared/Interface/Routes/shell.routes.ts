import type { Router } from 'voltis/http';
import { AppShellController } from '@shared/Interface/Controllers/AppShellController';

/**
 * The fallback route: a browser asking for a page at an address no route
 * has is answered with the shell and a 404, and the Vue router shows the
 * not-found page. Anything else that matches no route, such as a script's
 * request for data, still gets the plain 404.
 *
 * It is registered outside the web group, so the starter runs with no
 * database: the web group starts a session, and sessions are stored in
 * one. Once the application has its database and its sessions table
 * (`bun voltis session:install-table`), register it in the web group, as
 * below, and move each module's page routes into that group too. Pages
 * then have a session, and the shell writes its CSRF token for the client
 * to send:
 *
 *     router.group({ middleware: [HttpGroup.Web] }, (group) =>
 *     {
 *         group.fallback(AppShellController.showNotFound);
 *     });
 */
export function registerShellRoutes(router: Router): void
{
    router.fallback(AppShellController.showNotFound);
}
