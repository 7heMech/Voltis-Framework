import { ServiceProvider } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import { GoogleCalendarAdapter } from '@modules/Calendar/Infrastructure/Services/GoogleCalendarAdapter';

export class CalendarServiceProvider extends ServiceProvider
{
    public register(container: ServiceContainer): void
    {
        container.bind('CalendarSyncServiceInterface', GoogleCalendarAdapter);
    }

    public override boot(container: ServiceContainer): void
    {
        void container;
        // TODO: perform any post-registration setup for calendar infrastructure services
    }
}
