import type { AggregateRepositoryContract } from 'voltis/application';
import type { CalendarEvent } from '@modules/Calendar/Domain/Entities/CalendarEvent';

/**
 * The calendar events the Application layer changes, in the
 * repository's own verbs from AggregateRepositoryContract: find an
 * event by its id, then stage the events to insert, update or remove,
 * for the handler's commit to write. Calendar's own finders are
 * declared here, beside them, as its handlers need them: for example
 * findByDateRange() or findByTitle(). Reads that only display events
 * go through CalendarEventReadModelInterface instead.
 *
 * CalendarEventRepository implements it, and CalendarServiceProvider
 * binds the two.
 */
export interface CalendarEventRepositoryInterface extends AggregateRepositoryContract<CalendarEvent>
{
}
