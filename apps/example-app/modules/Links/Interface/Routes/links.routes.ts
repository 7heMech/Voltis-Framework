import type { Router } from 'voltis/http';
import { HttpGroup, ValidateSignatureMiddleware } from 'voltis/http';
import { LinkController } from '@modules/Links/Interface/Controllers/LinkController';

/**
 * Routes showcasing URL generation, signed URLs, redirects, and introspection.
 * Every route is named so it can be a reverse-routing / signing target.
 */
export function registerLinkRoutes(router: Router): void
{
    router.group({ prefix: '/links', middleware: [HttpGroup.Web] }, (group) =>
    {
        // Showcase index — generates every kind of URL and returns them as JSON.
        group.get('/', LinkController.index).name('links.index');

        // Named target routes for route() / action() generation.
        group.get('/profile/:id', LinkController.profile).name('links.profile');
        group.get('/dashboard', LinkController.dashboard).name('links.dashboard');
        group.get('/whereami', LinkController.whereAmI).name('links.whereami');

        // Redirect to a named route (302 + generated Location).
        group.get('/go', LinkController.goToDashboard).name('links.go');

        // Signed route guarded by the `signed` middleware — the framework way.
        group.get('/download/:file', LinkController.download)
            .name('links.download')
            .middleware(ValidateSignatureMiddleware);

        // Signed route verified manually inside the handler — the escape hatch.
        group.get('/verify/:file', LinkController.verify).name('links.verify');
    });
}
