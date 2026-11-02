import { AggregateRepository } from '@shared/Infrastructure/Persistence/AggregateRepository';
import { CalendarEvent } from '@modules/Calendar/Domain/Entities/CalendarEvent';
import { EventDate } from '@modules/Calendar/Domain/ValueObjects/EventDate';
import { EventTitle } from '@modules/Calendar/Domain/ValueObjects/EventTitle';
import type { CalendarEventRepositoryInterface } from '@modules/Calendar/Application/Contracts/CalendarEventRepositoryInterface';
import { calendarEvents } from '@modules/Calendar/Infrastructure/Persistence/Schema/CalendarEventsTable';
import type { InferInsert, InferRow } from 'voltis/database';

/**
 * The Calendar module's database repository: an aggregate repository
 * over calendar_events, mapping each row to a CalendarEvent and back.
 * The commit stamps created_at and updated_at under the table's
 * timestamps option, so the event never models them.
 */
export class CalendarEventRepository
    extends AggregateRepository<typeof calendarEvents, CalendarEvent>
    implements CalendarEventRepositoryInterface
{
    public static override readonly displayName: string = 'CalendarEventRepository';

    protected readonly table = calendarEvents;

    protected toDomain(row: InferRow<typeof calendarEvents>): CalendarEvent
    {
        return CalendarEvent.reconstitute(row.id, EventTitle.reconstitute(row.title), EventDate.reconstitute(row.date));
    }

    // The row type asks for the id, since the table's uuid key has no
    // default; the unit of work writes the event's own id, assigned by
    // CalendarEvent.create(), into the key column either way.
    protected toRow(event: CalendarEvent): InferInsert<typeof calendarEvents>
    {
        return {
            id: event.getId(),
            title: event.getTitle().getValue(),
            date: event.getDate().getValue(),
        };
    }
}
