import { AggregateRoot } from '@shared/Domain/AggregateRoot';
import type { EventDate } from '../ValueObjects/EventDate';
import type { EventTitle } from '../ValueObjects/EventTitle';

export class CalendarEvent extends AggregateRoot<string>
{
    private constructor(
        id: string,
        private title: EventTitle,
        private date: EventDate,
    )
    {
        super(id);
    }

    // TODO: static create(title: EventTitle, date: EventDate): CalendarEvent
    //   — generates a new id, fires CalendarEventCreated domain event

    // TODO: static reconstitute(id: string, title: EventTitle, date: EventDate): CalendarEvent
    //   — rehydrates from storage, no domain events fired

    public getTitle(): EventTitle
    {
        return this.title;
    }

    public getDate(): EventDate
    {
        return this.date;
    }
}
