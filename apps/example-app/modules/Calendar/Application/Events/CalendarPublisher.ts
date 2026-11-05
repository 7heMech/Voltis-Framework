import type { PublicationRegistrar } from 'voltis/events';

import { Publisher } from '@shared/Application/Events/Publisher';
import { CalendarEventCreated } from '@modules/Calendar/Domain/Events/CalendarEventCreated';
import { CalendarEventCreatedEvent } from '@modules/Calendar/Application/Events/CalendarEventCreatedEvent';

// Every domain event the Calendar module makes public, and the application
// event that publishes each: the one file that answers "what can other
// modules listen to?". CalendarModule registers it in its events() hook.
export class CalendarPublisher extends Publisher
{
    public static override readonly displayName: string = 'CalendarPublisher';

    public static publish(events: PublicationRegistrar): void
    {
        events.publish(CalendarEventCreated, CalendarEventCreatedEvent);
    }
}
