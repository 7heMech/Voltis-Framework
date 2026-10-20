import { ServiceProvider } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import { CalendarEventRepository } from '@modules/Calendar/Infrastructure/Persistence/CalendarEventRepository';
import { InMemoryCalendarEventReadModel } from '@modules/Calendar/Infrastructure/Persistence/InMemoryCalendarEventReadModel';
import { GoogleCalendarAdapter } from '@modules/Calendar/Infrastructure/Services/GoogleCalendarAdapter';

// The module's composition root: one binding per contract the
// Application layer depends on, so a missing one fails the boot.
export class CalendarServiceProvider extends ServiceProvider
{
    public register(container: ServiceContainer): void
    {
        container.bind('CalendarEventRepositoryInterface', CalendarEventRepository);
        container.bind('CalendarEventReadModelInterface', InMemoryCalendarEventReadModel);
        container.bind('CalendarSyncServiceInterface', GoogleCalendarAdapter);
    }

    public override boot(container: ServiceContainer): void
    {
        void container;
        // TODO: perform any post-registration setup for calendar infrastructure services
    }
}
