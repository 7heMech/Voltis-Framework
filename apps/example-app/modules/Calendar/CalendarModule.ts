import { Module } from 'voltis/system';
import type { ConfigModuleContribution } from 'voltis/config';
import type { ServiceContainer } from 'voltis/container';
import { Router } from 'voltis/http';

import { InMemoryCalendarEventRepository } from '@modules/Calendar/Infrastructure/Persistence/InMemoryCalendarEventRepository';
import { registerCalendarRoutes } from '@modules/Calendar/Interface/Routes/calendar.routes';
import { registerCalendarApiRoutes } from '@modules/Calendar/Interface/Routes/calendar-api.routes';
import { calendarConfig } from '@modules/Calendar/config/calendar';

export class CalendarModule extends Module
{
    public override config(): ConfigModuleContribution
    {
        return {
            calendar: calendarConfig,
        };
    }

    public register(container: ServiceContainer): void
    {
        container.bind('CalendarEventRepositoryInterface', InMemoryCalendarEventRepository);
        // TODO: container.bind('CalendarSyncServiceInterface', GoogleCalendarAdapter);
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        const router = await container.resolve(Router);
        registerCalendarRoutes(router);
        registerCalendarApiRoutes(router);
    }

    // Future optional hooks (all deferred):
    // middleware() — register module-level middleware aliases or groups
    // events()     — register event listeners/subscribers
    // commands()   — register or discover CLI commands provided by this module
    // jobs()       — register or discover queued jobs provided by this module
    // schedule()   — register scheduled tasks
}
