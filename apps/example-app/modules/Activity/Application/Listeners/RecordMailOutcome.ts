import { Clock } from 'voltis/datetime';
import type { SubscriptionRegistrar } from 'voltis/events';
import { MailFailedEvent, MailSentEvent } from 'voltis/mail';

import { Subscriber } from '@shared/Application/Listeners/Subscriber';
import { ActivityLog } from '@modules/Activity/Application/Services/ActivityLog';

// Records what became of each mail: two framework events, dispatched in
// the process that sent the mail, which is a queue worker for a queued
// one. Each carries the message's id and no body.
export class RecordMailOutcome extends Subscriber
{
    public static override readonly displayName: string = 'RecordMailOutcome';

    public constructor(private readonly activityLog: ActivityLog)
    {
        super();
    }

    public static subscribe(events: SubscriptionRegistrar<RecordMailOutcome>): void
    {
        events.on(MailSentEvent, (recorder, event) => recorder.recordSent(event));
        events.on(MailFailedEvent, (recorder, event) => recorder.recordFailed(event));
    }

    public recordSent(event: MailSentEvent): void
    {
        this.activityLog.record({
            kind: 'mail-sent',
            subject: event.messageId,
            heardBy: 'RecordMailOutcome',
            occurredAt: Clock.now().toIso(),
        });
    }

    public recordFailed(event: MailFailedEvent): void
    {
        this.activityLog.record({
            kind: `mail-failed-${ event.reason }`,
            subject: event.messageId,
            heardBy: 'RecordMailOutcome',
            occurredAt: Clock.now().toIso(),
        });
    }
}
