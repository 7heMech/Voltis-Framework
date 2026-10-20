import type { CalendarEventDTO } from '@modules/Calendar/Application/DTOs/CalendarEventDTO';

/**
 * The calendar's read side: events as DTOs, already the shape a
 * response carries, within an optional date range. Queries read here
 * rather than through the repository, which loads aggregates to change
 * them.
 */
export interface CalendarEventReadModelInterface
{
    events(fromDate: Date | undefined, toDate: Date | undefined): Promise<CalendarEventDTO[]>;
}
