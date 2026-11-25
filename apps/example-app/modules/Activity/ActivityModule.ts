import { Module } from 'voltis/system';
import type { ServiceContainer } from 'voltis/container';
import type { EventRegistrar } from 'voltis/events';
import { Router } from 'voltis/http';
import { SessionUserAttachedEvent } from 'voltis/session';

import { ActivityEvent } from '@modules/Activity/Application/Events/ActivityEvent';
import { ActivityPingedEvent } from '@modules/Activity/Application/Events/ActivityPingedEvent';
import { AcknowledgePing } from '@modules/Activity/Application/Listeners/AcknowledgePing';
import { ActivityAuditor } from '@modules/Activity/Application/Listeners/ActivityAuditor';
import { RecordCalendarSync } from '@modules/Activity/Application/Listeners/RecordCalendarSync';
import { RecordMailOutcome } from '@modules/Activity/Application/Listeners/RecordMailOutcome';
import { RecordPing } from '@modules/Activity/Application/Listeners/RecordPing';
import { RecordSessionSignIn } from '@modules/Activity/Application/Listeners/RecordSessionSignIn';
import { ActivityLog } from '@modules/Activity/Application/Services/ActivityLog';
import { Activity } from '@modules/Activity/Interface/Facades/Activity';
import { registerActivityRoutes } from '@modules/Activity/Interface/Routes/activity.routes';
import { CalendarSyncedEvent } from '@modules/Calendar/Application/Events/CalendarSyncedEvent';

/**
 * Showcase module for the Events module: it records what happens in the
 * app by listening — to its own events, to the application events the
 * Calendar and DatabaseDemo modules announce, and to the session's
 * sign-in, a framework event — and serves what it recorded at
 * `GET /activity`.
 */
export class ActivityModule extends Module
{
    public static readonly displayName: string = 'ActivityModule';

    public register(container: ServiceContainer): void
    {
        // One log for the listeners, the controller and the Activity facade:
        // an unregistered concrete would resolve transient, a log per use.
        container.singleton(ActivityLog, ActivityLog);
    }

    public override events(events: EventRegistrar): void
    {
        // Two listener classes in one call, run in the order given.
        events.listen(ActivityPingedEvent, [RecordPing, AcknowledgePing]);

        // One subscriber for several events, from this module and others.
        events.subscribe(ActivityAuditor);

        // A queued listener, for an event SyncCalendarJob dispatches: it
        // declares queued = true, and is registered as any listener is.
        events.listen(CalendarSyncedEvent, RecordCalendarSync);

        // A framework event, which the session dispatches when a user signs
        // in (the session demo under /security/session does this).
        events.listen(SessionUserAttachedEvent, RecordSessionSignIn);

        // Two more framework events, which the mail module dispatches once
        // a mail has been sent or will not be: one subscriber hears both.
        events.subscribe(RecordMailOutcome);

        // A closure, listening to a base class: it hears every Activity
        // event, after the listeners of the event's own class.
        events.listen(ActivityEvent, (event) =>
        {
            Activity.record({
                kind: 'activity-seen',
                subject: event.subject,
                heardBy: 'ActivityEvent listener',
                occurredAt: event.occurredAt.toIso(),
            });
        });
    }

    public override async boot(container: ServiceContainer): Promise<void>
    {
        Activity.bind(await container.resolve(ActivityLog));

        const router = await container.resolve(Router);
        registerActivityRoutes(router);
    }
}
