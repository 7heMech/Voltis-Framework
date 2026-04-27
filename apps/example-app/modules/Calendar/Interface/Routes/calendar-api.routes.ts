import type { Router } from 'voltis/http';
import { HttpGroup } from 'voltis/http';
import { CalendarController } from '@modules/Calendar/Interface/Controllers/CalendarController';
import { CalendarMiddlewareGroup } from '@modules/Calendar/Interface/Middleware/CalendarMiddlewareGroups';
import { CalendarThrottleMiddleware } from '@modules/Calendar/Interface/Middleware/CalendarThrottleMiddleware';

export function registerCalendarApiRoutes(router: Router): void
{
    // Demonstrates the CalendarAdmin composed group — expands to HttpGroup.Web + CalendarAdminMiddleware.
    router.group({
        prefix: '/api/calendar',
        middleware: [HttpGroup.Api, CalendarMiddlewareGroup.CalendarAdmin],
    }, (group) =>
    {
        group.get('/', CalendarController.index);
        group.post('/', CalendarController.store);
        group.get('/:id', CalendarController.show);

        // Demonstrates middleware params applied directly at the route level.
        // The export endpoint is more restricted — 5 exports per hour.
        group.get('/export', CalendarController.index)
            .middleware(CalendarThrottleMiddleware.with(5, '1h'));

        group.delete('/:id', CalendarController.destroy);
    });
}
