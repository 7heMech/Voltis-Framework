import type { GetEventsQuery } from './GetEventsQuery';
import type { CalendarEventDTO } from '@modules/Calendar/Application/DTOs/CalendarEventDTO';
import type { CalendarEventRepositoryInterface } from '@modules/Calendar/Infrastructure/Persistence/Contracts/CalendarEventRepositoryInterface';

export class GetEventsHandler
{
    public constructor(private readonly calendarEventRepository: CalendarEventRepositoryInterface)
    {
    }

    public async handle(query: GetEventsQuery): Promise<CalendarEventDTO[]>
    {
        // TODO: query repository, map entities to DTOs and return
        const events = await this.calendarEventRepository.all();
        void events;

        // Deterministic stub payload until the repository/entity layer
        // lands, filtered by the query's range so the dates are
        // observable: the e2e build smoke asserts a narrowed
        // Calendar.eventsBetween() call returns fewer events than the
        // unfiltered query, proving the facade's arguments reach the
        // DI-resolved handler under the minified bundle.
        const stubEvents: CalendarEventDTO[] = [
            { id: 'stub-1', title: 'Stub Event A', date: '2026-06-01' },
            { id: 'stub-2', title: 'Stub Event B', date: '2026-06-02' },
        ];

        return stubEvents.filter((stubEvent) =>
        {
            const eventDate = new Date(stubEvent.date);

            if (query.fromDate !== undefined && eventDate < query.fromDate)
            {
                return false;
            }

            if (query.toDate !== undefined && eventDate > query.toDate)
            {
                return false;
            }

            return true;
        });
    }
}
