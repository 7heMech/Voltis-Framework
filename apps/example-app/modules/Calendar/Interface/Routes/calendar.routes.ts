import type { Router } from 'voltis/http';
import { CalendarController } from '@modules/Calendar/Interface/Controllers/CalendarController';

export function registerCalendarRoutes(router: Router): void
{
    // Example of a plain function route handler — no controller needed for simple responses.
    router.get('/health', (context) =>
    {
        return context.response.json({ status: 'ok' });
    });

    router.group('/calendar', (group) =>
    {
        // TODO: group.middleware(CalendarAuthMiddleware) once middleware groups are wired.

        group.get('/', CalendarController.index);
        group.get('/:id', CalendarController.show);
        group.post('/', CalendarController.store);
        group.delete('/:id', CalendarController.destroy);
    });
}
