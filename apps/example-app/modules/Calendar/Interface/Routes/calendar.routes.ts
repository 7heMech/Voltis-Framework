import type { Router } from 'voltis/http';
import { HttpGroup, NotFoundException } from 'voltis/http';
import { RequestLoggingMiddleware } from 'voltis/logging';
import { CalendarController } from '@modules/Calendar/Interface/Controllers/CalendarController';
import { CalendarMiddlewareAlias } from '@modules/Calendar/Interface/Middleware/CalendarMiddlewareAliases';

export function registerCalendarRoutes(router: Router): void
{
    // Health-check route — plain function handler (no controller needed) that
    // opts out of request logging via .withoutMiddleware(). Health probes are
    // the canonical use case: they fire constantly from load balancers and
    // orchestrators, so adding a log entry per probe is pure noise. The route
    // still runs through every other global middleware — only the named
    // middleware is skipped. See docs/system/kernels.md → "Opting routes out
    // of global middleware".
    router.get('/health', (context) =>
    {
        return context.response.json({ status: 'ok' });
    }).withoutMiddleware(RequestLoggingMiddleware);

    // Error-page showcase: this handler always throws, so navigating here in a
    // browser (Accept: text/html) renders the framework's built-in HTML error
    // page via ErrorPageRenderer, while an API client (Accept: application/json)
    // receives the JSON { code, message } envelope — the same exception, negotiated.
    router.get('/error-404-demo', () =>
    {
        throw new NotFoundException(
            "There's nothing at this address — but this tidy error screen is Voltis's built-in HTML error page.",
        );
    });

    // Demonstrates consuming HttpGroup.Web (shared stack) and the CalendarAuth alias together
    // via the group options object. Both keys are expanded to flat middleware at compile time.
    router.group({
        prefix: '/calendar',
        middleware: [HttpGroup.Web, CalendarMiddlewareAlias.CalendarAuth],
    }, (group) =>
    {
        group.get('/', CalendarController.index);
        group.get('/:id', CalendarController.show);
        group.post('/', CalendarController.store);
        group.delete('/:id', CalendarController.destroy);
    });
}

