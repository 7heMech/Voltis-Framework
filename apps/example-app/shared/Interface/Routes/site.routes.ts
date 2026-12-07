import type { Router } from 'voltis/http';
import { HttpGroup } from 'voltis/http';
import { AppShellController } from '@shared/Interface/Controllers/AppShellController';
import { SiteController } from '@shared/Interface/Controllers/SiteController';

/**
 * The routes no one module owns: the front page, and the fallback route.
 */
export function registerSiteRoutes(router: Router): void
{
    // The front page, a server-rendered view. It reads no session, so it
    // sits outside the web group.
    router.get('/', SiteController.home).name('home');

    // The fallback route: a browser asking for a page at an address no
    // route has is answered with the Vue application's shell and a 404, and
    // the Vue router shows its not-found page. It is registered in the web
    // group, as the calendar's pages are, so the shell has a session to
    // write the CSRF token of. The users module's pages sit outside every
    // group instead, so that they open before the app has a database.
    // Anything else that matches no route, such as a script's request for
    // data, still gets the plain 404.
    router.group({ middleware: [HttpGroup.Web] }, (group) =>
    {
        group.fallback(AppShellController.showNotFound);
    });

    // The shell with no session, for the e2e build smoke
    // (scripts/e2e-build-smoke-test.ts), which has no database and so
    // cannot ask for a page in the web group: writing the CSRF token stores
    // the session. It proves the shell's asset tags, read from the build's
    // manifest, survive the minified bundle.
    router.get('/_diagnostics/shell', AppShellController.show);
}
