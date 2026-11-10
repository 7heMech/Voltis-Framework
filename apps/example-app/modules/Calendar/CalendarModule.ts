import { Module } from 'voltis/system';
import type { ConfigModuleContribution } from 'voltis/config';
import type { ServiceContainer } from 'voltis/container';
import { Weekday } from 'voltis/datetime';
import type { EventRegistrar } from 'voltis/events';
import type { Schedule } from 'voltis/queue';
import type { MiddlewareRegistrationContext } from 'voltis/http';
import { HttpGroup, Router } from 'voltis/http';
import { CalendarServiceProvider } from '@modules/Calendar/Infrastructure/Providers/CalendarServiceProvider';
import { CalendarEventCreated } from '@modules/Calendar/Domain/Events/CalendarEventCreated';
import { CalendarPublisher } from '@modules/Calendar/Application/Events/CalendarPublisher';
import { SyncCalendarJob } from '@modules/Calendar/Application/Jobs/SyncCalendarJob';
import { LogCalendarEventCreated } from '@modules/Calendar/Application/Listeners/LogCalendarEventCreated';
import { GetEventsHandler } from '@modules/Calendar/Application/Queries/GetEvents/GetEventsHandler';
import { CalendarVisit } from '@modules/Calendar/Application/Services/CalendarVisit';
import { Calendar } from '@modules/Calendar/Interface/Facades/Calendar';
import { Visit } from '@modules/Calendar/Interface/Facades/Visit';
import { registerCalendarRoutes } from '@modules/Calendar/Interface/Routes/calendar.routes';
import { registerCalendarApiRoutes } from '@modules/Calendar/Interface/Routes/calendar-api.routes';
import { calendarConfig } from '@modules/Calendar/config/calendar';
import { CalendarMiddlewareGroup } from '@modules/Calendar/Interface/Middleware/CalendarMiddlewareGroups';
import { CalendarMiddlewareAlias } from '@modules/Calendar/Interface/Middleware/CalendarMiddlewareAliases';
import { CalendarAuthMiddleware } from '@modules/Calendar/Interface/Middleware/CalendarAuthMiddleware';
import { CalendarAdminMiddleware } from '@modules/Calendar/Interface/Middleware/CalendarAdminMiddleware';
import { CalendarThrottleMiddleware } from '@modules/Calendar/Interface/Middleware/CalendarThrottleMiddleware';
import { CalendarPremiumMiddleware } from '@modules/Calendar/Interface/Middleware/CalendarPremiumMiddleware';

export class CalendarModule extends Module
{
    public static readonly displayName: string = 'CalendarModule';

    public override config(): ConfigModuleContribution
    {
        return {
            calendar: calendarConfig,
        };
    }

    public register(container: ServiceContainer): void
    {
        this.registerServiceProviders(container, [CalendarServiceProvider]);

        // The Calendar facade fronts this handler, so it must be a genuine
        // singleton: an unregistered concrete resolves transient, and the
        // facade's boot-bound instance would silently diverge from the
        // controller's per-request injection — along with the read model
        // sitting behind it. One registration, one shared graph.
        container.singleton(GetEventsHandler, GetEventsHandler);

        // The Visit facade is the request-scoped counterpart: its backing
        // service must be registered request-scoped, or the facade's
        // bind-time lifetime guard fails the boot — the per-request store
        // only memoises request-scoped registrations.
        container.requestScoped(CalendarVisit, CalendarVisit);
    }

    public override middleware({ group, alias }: MiddlewareRegistrationContext): void
    {
        // CalendarAdmin composes the shared Web group in, then adds Calendar-specific admin
        // middleware on top — demonstrating group composition.
        group.add(CalendarMiddlewareGroup.CalendarAdmin, [
            HttpGroup.Web,
            CalendarAdminMiddleware,
        ]);

        group.add(CalendarMiddlewareGroup.CalendarPremium, [CalendarPremiumMiddleware]);

        alias.add(CalendarMiddlewareAlias.CalendarAuth, CalendarAuthMiddleware);

        // Demonstrates middleware params via with() — 30 requests per 30 seconds for calendar
        // routes. The defaults on CalendarThrottleMiddleware are 60/1m, so this overrides both.
        alias.add(CalendarMiddlewareAlias.CalendarThrottle, CalendarThrottleMiddleware.with(30, '30s'));
    }

    public override events(events: EventRegistrar): void
    {
        // The module's own reaction to its domain event — it runs once the
        // commit that writes the calendar event stands.
        events.listen(CalendarEventCreated, LogCalendarEventCreated);

        // What other modules may listen to: CalendarPublisher publishes
        // CalendarEventCreated as CalendarEventCreatedEvent. The inline form,
        // events.publish(CalendarEventCreated, CalendarEventCreatedEvent),
        // registers the same publication.
        events.publish(CalendarPublisher);
    }

    public override schedule(schedule: Schedule): void
    {
        // The jobs the module runs on a timetable. A queue worker queues each
        // run as it comes due, one worker per run however many are running,
        // so these run only while a worker for the database queue connection
        // is up; under the sync driver nothing runs them.

        // On weekdays, every six hours, through a cron expression: minute,
        // hour, day of the month, month and weekday.
        schedule.job(SyncCalendarJob, { provider: 'google' }).cron('0 */6 * * 1-5').timezone('Europe/London');

        // At weekends, once a day, at 09:00 London time.
        schedule.job(SyncCalendarJob, { provider: 'google' })
            .weeklyOn([Weekday.Saturday, Weekday.Sunday], '09:00')
            .timezone('Europe/London');
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        await this.bootServiceProviders(container);

        // Bind the Calendar facade's backing service eagerly — boot() runs
        // after every module has registered and before the server accepts
        // requests, so the facade is live for every handler.
        Calendar.bind(await container.resolve(GetEventsHandler));

        // The Visit facade binds a RECIPE (token + container), not an
        // instance — reads resolve per request through the active request
        // scope the kernel opens around each dispatch.
        Visit.bind(CalendarVisit, container);

        const router = await container.resolve(Router);
        registerCalendarRoutes(router);
        registerCalendarApiRoutes(router);
    }
}

