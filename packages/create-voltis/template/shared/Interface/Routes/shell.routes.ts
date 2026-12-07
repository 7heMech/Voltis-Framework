import type { Router } from 'voltis/http';
import { AppShellController } from '@shared/Interface/Controllers/AppShellController';

/**
 * The fallback route: a browser asking for a page at an address no route
 * has is answered with the shell and a 404, and the Vue router shows the
 * not-found page. Anything else that matches no route, such as a script's
 * request for data, still gets the plain 404.
 *
 * It is registered outside the web group, as the modules' page routes
 * are, so every page opens with no database: the web group starts a
 * session, and sessions are stored in one. The shell such a page starts
 * in carries no CSRF token, so the browser's client asks /data/csrf-token
 * for one before its first request that needs one (csrf.routes.ts).
 */
export function registerShellRoutes(router: Router): void
{
    router.fallback(AppShellController.showNotFound);
}
