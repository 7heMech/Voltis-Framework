import type { Router } from 'voltis/http';
import { HttpGroup } from 'voltis/http';
import { CalendarController } from '@modules/Calendar/Interface/Controllers/CalendarController';
import { CalendarMiddlewareAlias } from '@modules/Calendar/Interface/Middleware/CalendarMiddlewareAliases';

export function registerCalendarRoutes(router: Router): void
{
    // Example of a plain function route handler — no controller needed for simple responses.
    router.get('/health', (context) =>
    {
        return context.response.json({ status: 'ok' });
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

