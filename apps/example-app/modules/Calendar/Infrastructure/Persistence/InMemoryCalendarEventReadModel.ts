import { Instant } from 'voltis/datetime';

import type { CalendarEventDTO } from '@modules/Calendar/Application/DTOs/CalendarEventDTO';
import type { CalendarEventReadModelInterface } from '@modules/Calendar/Infrastructure/Persistence/Contracts/CalendarEventReadModelInterface';

/**
 * The calendar's read model, held in memory: two fixed events, filtered
 * by date. Deliberately not the database: the e2e build smoke drives
 * Calendar with no database server, and asserts on exactly these two
 * events through the controller, the Calendar facade and its helper.
 * The DatabaseDemo module shows reads against a live database.
 */
export class InMemoryCalendarEventReadModel implements CalendarEventReadModelInterface
{
    private static readonly EVENTS: readonly CalendarEventDTO[] = [
        { id: 'stub-1', title: 'Stub Event A', date: '2026-06-01' },
        { id: 'stub-2', title: 'Stub Event B', date: '2026-06-02' },
    ];

    public async events(fromDate: Date | undefined, toDate: Date | undefined): Promise<CalendarEventDTO[]>
    {
        return InMemoryCalendarEventReadModel.EVENTS.filter((event) =>
        {
            // An event's date stands for the start of its day, in UTC.
            const eventStart = Instant.fromIso(`${event.date}T00:00:00Z`);

            if (fromDate !== undefined && eventStart.isBefore(Instant.fromDate(fromDate)))
            {
                return false;
            }

            if (toDate !== undefined && eventStart.isAfter(Instant.fromDate(toDate)))
            {
                return false;
            }

            return true;
        });
    }
}
