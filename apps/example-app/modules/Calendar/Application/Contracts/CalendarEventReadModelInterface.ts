import type { Instant } from 'voltis/datetime';
import type { CalendarEventDTO } from '@modules/Calendar/Application/DTOs/CalendarEventDTO';

/**
 * The calendar's read side: events as DTOs, already the shape a
 * response carries, within an optional date range. Queries read here
 * rather than through the repository, which loads aggregates to change
 * them.
 *
 * InMemoryCalendarEventReadModel implements it, and
 * CalendarServiceProvider binds the two.
 */
export interface CalendarEventReadModelInterface
{
    events(fromDate: Instant | undefined, toDate: Instant | undefined): Promise<CalendarEventDTO[]>;
}
