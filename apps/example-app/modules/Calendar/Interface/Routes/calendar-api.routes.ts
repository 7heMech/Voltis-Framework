import type { Router } from 'voltis/http';
import { HttpStatus } from 'voltis/http';

// TODO: import { CalendarController } from '../Controllers/CalendarController';
// TODO: import { CalendarAuthMiddleware } from '../Middleware/CalendarAuthMiddleware';

export function registerCalendarApiRoutes(router: Router): void
{
    router.group('/api/calendar', (group) =>
    {
        // TODO: group.middleware(CalendarAuthMiddleware);

        // Target syntax once bindController + DI are implemented:
        // TODO: group.get('/', CalendarController.index)
        // TODO: group.post('/', CalendarController.store)
        // TODO: group.get('/:id', CalendarController.show)
        // TODO: group.delete('/:id', CalendarController.destroy)

        group.get('/', (context) =>
        {
            context.response.json({
                route: 'api.calendar.index',
                data: [],
            });
        });

        group.post('/', (context) =>
        {
            context.response.json({
                route: 'api.calendar.store',
                message: 'Create event — TODO: implement via CreateEventHandler',
            }, HttpStatus.CREATED);
        });

        group.get('/:id', (context) =>
        {
            context.response.json({
                route: 'api.calendar.show',
                id: context.request.params.id,
            });
        });

        group.delete('/:id', (context) =>
        {
            context.response.json({
                route: 'api.calendar.destroy',
                id: context.request.params.id,
            });
        });
    });
}
