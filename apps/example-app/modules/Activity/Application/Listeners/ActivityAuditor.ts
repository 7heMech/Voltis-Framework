import type { SubscriptionRegistrar } from 'voltis/events';

import { Subscriber } from '@shared/Application/Listeners/Subscriber';
import { ActivityLog } from '@modules/Activity/Application/Services/ActivityLog';
import { ActivityPingedEvent } from '@modules/Activity/Application/Events/ActivityPingedEvent';
import { CalendarEventCreatedEvent } from '@modules/Calendar/Application/Events/CalendarEventCreatedEvent';
import { DemoUserCreatedEvent } from '@modules/DatabaseDemo/Application/Events/DemoUserCreatedEvent';

// One subscriber for several events, sharing the dependency its constructor
// declares. Two of the events belong to other modules: Calendar and
// DatabaseDemo announce them as application events, which any module may
// listen to; their domain events stay inside them.
export class ActivityAuditor extends Subscriber
{
    public static override readonly displayName: string = 'ActivityAuditor';

    public constructor(private readonly activityLog: ActivityLog)
    {
        super();
    }

    public static subscribe(events: SubscriptionRegistrar<ActivityAuditor>): void
    {
        events.on(ActivityPingedEvent, (auditor, event) => auditor.auditPing(event));
        events.on(CalendarEventCreatedEvent, (auditor, event) => auditor.auditCalendarEvent(event));
        events.on(DemoUserCreatedEvent, (auditor, event) => auditor.auditDemoUser(event));
    }

    public auditPing(event: ActivityPingedEvent): void
    {
        this.activityLog.record({ kind: 'ping-audited', subject: event.pingId, heardBy: 'ActivityAuditor', occurredAt: event.occurredAt.toIso() });
    }

    public auditCalendarEvent(event: CalendarEventCreatedEvent): void
    {
        this.activityLog.record({
            kind: 'calendar-event-created',
            subject: event.calendarEventId,
            heardBy: 'ActivityAuditor',
            occurredAt: event.createdAt.toIso(),
        });
    }

    public auditDemoUser(event: DemoUserCreatedEvent): void
    {
        this.activityLog.record({
            kind: 'demo-user-created',
            subject: String(event.userId),
            heardBy: 'ActivityAuditor',
            occurredAt: event.occurredAt.toIso(),
        });
    }
}
