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

    // The id is the event's own, assigned by CalendarEvent.create(), so
    // the row carries it: the table's uuid key has no default to fill it.
    protected toRow(event: CalendarEvent): InferInsert<typeof calendarEvents>
    {
        return {
            id: event.getId(),
            title: event.getTitle().getValue(),
            date: event.getDate().getValue(),
        };
    }
}
