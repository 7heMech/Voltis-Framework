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
        void query;
        // TODO: query repository, map entities to DTOs and return
        const events = await this.calendarEventRepository.all();
        void events;

        // Deterministic stub payload until the repository/entity layer lands.
        // The e2e build smoke test asserts on this shape to prove the
        // DI-resolved handler is actually invoked under the minified bundle.
        return [
            { id: 'stub-1', title: 'Stub Event A', date: '2026-06-01' },
            { id: 'stub-2', title: 'Stub Event B', date: '2026-06-02' },
        ];
    }
}
