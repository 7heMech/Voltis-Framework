import type { Router } from 'voltis/http';
import { HttpGroup } from 'voltis/http';
import { ActivityController } from '@modules/Activity/Interface/Controllers/ActivityController';

export function registerActivityRoutes(router: Router): void
{
    router.group({ prefix: '/activity', middleware: [HttpGroup.Api] }, (group) =>
    {
        // What the listeners recorded: pings, calendar events created through
        // POST /api/calendar, and demo users created through
        // POST /database/repository.
        group.get('/', ActivityController.index).name('activity.index');

        // Dispatches an event to two listener classes, a subscriber and a closure.
        group.post('/ping', ActivityController.ping).name('activity.ping');
    });
}
