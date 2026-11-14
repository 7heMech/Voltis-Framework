import { ApplicationEvent } from '@shared/Application/Events/ApplicationEvent';

// The Calendar module's announcement that a provider's calendar was synced,
// dispatched by SyncCalendarJob. It holds plain values only, as an event a
// queued listener hears must: the Activity module records it through one.
export class CalendarSyncedEvent extends ApplicationEvent
{
    public static override readonly displayName: string = 'CalendarSyncedEvent';

    public constructor(
        public readonly provider: string,
        public readonly syncedEventCount: number,
        public readonly calendarEventCount: number,
    )
    {
        super();
    }
}
