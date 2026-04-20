import type { Router } from 'voltis/http';
import { CalendarController } from '@modules/Calendar/Interface/Controllers/CalendarController';

export function registerCalendarApiRoutes(router: Router): void
{
    router.group('/api/calendar', (group) =>
    {
        // TODO: group.middleware(CalendarAuthMiddleware) once middleware groups are wired.

        group.get('/', CalendarController.index);
        group.post('/', CalendarController.store);
        group.get('/:id', CalendarController.show);
        group.delete('/:id', CalendarController.destroy);
    });
}
