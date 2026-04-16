import type { Router } from 'voltis/http';

// TODO: import { CalendarController } from '../Controllers/CalendarController';
// TODO: import { CalendarAuthMiddleware } from '../Middleware/CalendarAuthMiddleware';

export function registerCalendarRoutes(router: Router): void
{
    router.group('/calendar', (group) =>
    {
        // TODO: group.middleware(CalendarAuthMiddleware);

        // Target syntax once bindController + DI are implemented:
        // TODO: group.get('/', CalendarController.index)
        // TODO: group.get('/:id', CalendarController.show)
        // TODO: group.post('/', CalendarController.store)
        // TODO: group.delete('/:id', CalendarController.destroy)

        group.get('/', (context) =>
        {
            context.response.json({
                route: 'calendar.index',
                message: 'Calendar events listing',
                data: [],
            });
        });

        group.get('/:id', (context) =>
        {
            context.response.json({
                route: 'calendar.show',
                id: context.request.params.id,
            });
        });
    });
}
