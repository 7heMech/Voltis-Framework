import { AggregateRepository } from '@shared/Infrastructure/Persistence/AggregateRepository';
import { calendarEvents } from '@modules/Calendar/Infrastructure/Persistence/Schema/CalendarEventsTable';
import type { CalendarEvent } from '@modules/Calendar/Domain/Entities/CalendarEvent';
import type { InferInsert, InferRow } from 'voltis/database';

/**
 * The Calendar module's database repository: an aggregate repository
 * over calendar_events, mapping each row to a CalendarEvent and back.
 *
 * TODO: implement toDomain() and toRow(), and bind this repository in
 * place of InMemoryCalendarEventRepository, once calendar_events
 * declares the timestamps() pair under its timestamps option, so the
 * commit stamps the audit columns the event does not model. Until then
 * nothing binds it, and the module runs on the in-memory repository.
 */
export class CalendarEventRepository extends AggregateRepository<typeof calendarEvents, CalendarEvent>
{
    protected readonly table = calendarEvents;

    protected toDomain(_row: InferRow<typeof calendarEvents>): CalendarEvent
    {
        throw new Error('Not yet implemented.');
    }

    protected toRow(_event: CalendarEvent): InferInsert<typeof calendarEvents>
    {
        throw new Error('Not yet implemented.');
    }
}
