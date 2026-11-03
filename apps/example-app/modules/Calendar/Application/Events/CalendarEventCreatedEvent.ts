import type { Instant } from 'voltis/datetime';

import { ApplicationEvent } from '@shared/Application/Events/ApplicationEvent';
import type { CalendarEventCreated } from '@modules/Calendar/Domain/Events/CalendarEventCreated';

// The Calendar module's public announcement that an event was created:
// what other modules listen to, never the domain event behind it.
// CalendarPublisher publishes CalendarEventCreated as this, through from().
export class CalendarEventCreatedEvent extends ApplicationEvent
{
    public static override readonly displayName: string = 'CalendarEventCreatedEvent';

    public constructor(
        public readonly calendarEventId: string,
        public readonly createdAt: Instant,
    )
    {
        super();
    }

    // A published event is a new event, with an occurredAt of its own (the
    // moment the commit released it), so the time the domain event recorded
    // is copied across as createdAt.
    public static from(event: CalendarEventCreated): CalendarEventCreatedEvent
    {
        return new CalendarEventCreatedEvent(event.calendarEventId, event.occurredAt);
    }
}
