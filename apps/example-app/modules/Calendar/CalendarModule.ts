import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import { Router } from 'voltis/http';

import { InMemoryCalendarEventRepository } from '@modules/Calendar/Infrastructure/Persistence/InMemoryCalendarEventRepository';
import { registerCalendarRoutes } from '@modules/Calendar/Interface/Routes/calendar.routes';
import { registerCalendarApiRoutes } from '@modules/Calendar/Interface/Routes/calendar-api.routes';

export class CalendarModule extends Module
{
    public register(container: ServiceContainer): void
    {
        container.bind('CalendarEventRepositoryInterface', InMemoryCalendarEventRepository);
        // TODO: container.bind('CalendarSyncServiceInterface', GoogleCalendarAdapter);
    }

    public async boot(container: ServiceContainer): Promise<void>
    {
        const router = await container.resolve(Router);
        registerCalendarRoutes(router);
        registerCalendarApiRoutes(router);
    }

    // Future optional hooks (all deferred):
    // config()     — declare module config schema/defaults merged with global config
    // middleware() — register module-level middleware aliases or groups
    // events()     — register event listeners/subscribers
    // commands()   — register or discover CLI commands provided by this module
    // jobs()       — register or discover queued jobs provided by this module
    // schedule()   — register scheduled tasks
}
