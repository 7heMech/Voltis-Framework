import type { HttpResponse, RouteContext, Router } from 'voltis/http';
import { HttpGroup } from 'voltis/http';

/** Makes the session's token, when it has none yet. The session middleware writes it on the answer. */
function makeCsrfToken(context: RouteContext): HttpResponse
{
    context.session.csrfToken();

    return context.response.noContent();
}

/**
 * The route the browser's client asks for the session's CSRF token.
 *
 * The users module's pages open outside the web group, so that they
 * open before the app has a database, and the shell they start in
 * carries no token.
 * Before the first request that needs one, the client asks here: its
 * csrfTokenPath option, in shared/resources/client.ts, names this route.
 * The route is in the web group, so the session's token comes back in
 * the answer's X-CSRF-Token header, as it does from every route there.
 *
 * Asking stores a session for the visitor, as opening a page with a form
 * does, and the request that needed the token follows straight after.
 */
export function registerCsrfTokenRoutes(router: Router): void
{
    router.group({ middleware: [HttpGroup.Web] }, (group) =>
    {
        group.get('/data/csrf-token', makeCsrfToken).name('csrf-token');
    });
}
