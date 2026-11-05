import { DomainEvent } from '@shared/Domain/DomainEvent';

// Recorded by CalendarEvent.create(). The commit that writes the event
// releases it — to LogCalendarEventCreated, and, through CalendarPublisher,
// to other modules as CalendarEventCreatedEvent.
export class CalendarEventCreated extends DomainEvent
{
    public static override readonly displayName: string = 'CalendarEventCreated';

    public constructor(public readonly calendarEventId: string)
    {
        super();
    }
}
