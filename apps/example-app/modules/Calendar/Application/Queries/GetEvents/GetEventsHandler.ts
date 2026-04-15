import type { GetEventsQuery } from './GetEventsQuery';
import type { CalendarEventDTO } from '@modules/Calendar/Application/DTOs/CalendarEventDTO';
import type { CalendarEventRepositoryInterface } from '@modules/Calendar/Infrastructure/Persistence/Contracts/CalendarEventRepositoryInterface';

export class GetEventsHandler
{
    // TODO: constructor(private readonly repository: CalendarEventRepositoryInterface) {}

    public async handle(query: GetEventsQuery): Promise<CalendarEventDTO[]>
    {
        // TODO: query repository, map entities to DTOs and return
        return [];
    }
}
