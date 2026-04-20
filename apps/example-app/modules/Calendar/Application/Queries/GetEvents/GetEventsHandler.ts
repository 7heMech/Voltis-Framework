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
        return [];
    }
}
