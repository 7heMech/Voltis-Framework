import { Handler } from '@shared/Application/Handlers/Handler';
import { CalendarEvent } from '@modules/Calendar/Domain/Entities/CalendarEvent';
import { EventDate } from '@modules/Calendar/Domain/ValueObjects/EventDate';
import { EventTitle } from '@modules/Calendar/Domain/ValueObjects/EventTitle';
import type { CalendarEventRepositoryInterface } from '@modules/Calendar/Infrastructure/Persistence/Contracts/CalendarEventRepositoryInterface';
import type { CreateEventAction } from './CreateEventAction';

/** Creates a calendar event, writes it, and hands back its id. */
export class CreateEventHandler extends Handler
{
    public constructor(private readonly calendarEvents: CalendarEventRepositoryInterface)
    {
        super();
    }

    public async handle(action: CreateEventAction): Promise<string>
    {
        // TODO: refuse an event that overlaps another, through
        // CalendarEventConflictChecker, once the checker is implemented.
        const event = CalendarEvent.create(EventTitle.create(action.title), EventDate.create(action.date));

        this.calendarEvents.stage(event);   // no SQL yet
        await this.commit();                // one INSERT, stamped with created_at and updated_at

        // TODO: dispatch the CalendarEventCreated the event recorded, once
        // the Events module pulls domain events after the commit.
        return event.getId();
    }
}
