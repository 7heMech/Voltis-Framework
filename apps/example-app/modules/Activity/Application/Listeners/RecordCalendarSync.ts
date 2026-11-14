import { Listener } from '@shared/Application/Listeners/Listener';
import { ActivityLog } from '@modules/Activity/Application/Services/ActivityLog';
import type { CalendarSyncedEvent } from '@modules/Calendar/Application/Events/CalendarSyncedEvent';

// Records a calendar sync in the activity log, as a queued listener: each
// event it hears is delivered through the queue, which runs it in a job of
// its own. Under the sync driver that happens at once, in the process that
// dispatched the event, so the entry shows at GET /activity. Under the
// database driver a queue worker runs it, so the entry goes to that
// worker's own log, which lives in the worker's memory, not the server's.
export class RecordCalendarSync extends Listener
{
    public static override readonly displayName: string = 'RecordCalendarSync';

    public static override readonly queued: boolean = true;

    public constructor(private readonly activityLog: ActivityLog)
    {
        super();
    }

    public handle(event: CalendarSyncedEvent): void
    {
        this.activityLog.record({
            kind: 'calendar-synced',
            subject: event.provider,
            heardBy: 'RecordCalendarSync',
            occurredAt: event.occurredAt.toIso(),
        });
    }
}
