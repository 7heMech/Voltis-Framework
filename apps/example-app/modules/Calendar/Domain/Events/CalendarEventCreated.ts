import { DomainEvent } from '@shared/Domain/DomainEvent';

export class CalendarEventCreated extends DomainEvent
{
    public constructor(public readonly calendarEventId: string)
    {
        super();
    }
}
