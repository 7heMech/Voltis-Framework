import { log } from 'voltis/logging';

import { Listener } from '@shared/Application/Listeners/Listener';
import type { CalendarEventCreated } from '@modules/Calendar/Domain/Events/CalendarEventCreated';

// Reacts to the Calendar module's own domain event, inside the module: it
// runs once the commit that wrote the event stands, so the row it names is
// there to read. getAggregateId() is the id the commit stamped it with.
export class LogCalendarEventCreated extends Listener
{
    public static override readonly displayName: string = 'LogCalendarEventCreated';

    public handle(event: CalendarEventCreated): void
    {
        log().channel('Calendar').info('Calendar event created', { calendarEventId: event.getAggregateId() });
    }
}
