import { Identity } from 'voltis/domain';

import { AggregateRoot } from '@shared/Domain/AggregateRoot';
import { CalendarEventCreated } from '@modules/Calendar/Domain/Events/CalendarEventCreated';
import type { EventDate } from '@modules/Calendar/Domain/ValueObjects/EventDate';
import type { EventTitle } from '@modules/Calendar/Domain/ValueObjects/EventTitle';

export class CalendarEvent extends AggregateRoot<string>
{
    public static readonly displayName: string = 'CalendarEvent';

    private constructor(
        identity: Identity<string>,
        private title: EventTitle,
        private date: EventDate,
    )
    {
        super(identity);
    }

    // A new event: calendar_events is uuid-keyed, so the id is a fresh
    // UUIDv7 from the start, and CalendarEventCreated is recorded on it.
    public static create(title: EventTitle, date: EventDate): CalendarEvent
    {
        const event = new CalendarEvent(Identity.uuid(), title, date);
        event.addDomainEvent(new CalendarEventCreated(event.getId()));
        return event;
    }

    // An event loaded from storage: its stored id, and no domain events.
    public static reconstitute(id: string, title: EventTitle, date: EventDate): CalendarEvent
    {
        return new CalendarEvent(Identity.of(id), title, date);
    }

    public getTitle(): EventTitle
    {
        return this.title;
    }

    public getDate(): EventDate
    {
        return this.date;
    }
}
