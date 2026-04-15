import type { CreateEventCommand } from './CreateEventCommand';
import type { CalendarEventRepositoryInterface } from '@modules/Calendar/Infrastructure/Persistence/Contracts/CalendarEventRepositoryInterface';

export class CreateEventHandler
{
    // TODO: constructor(private readonly repository: CalendarEventRepositoryInterface) {}

    public async handle(command: CreateEventCommand): Promise<void>
    {
        // TODO: create CalendarEvent via CalendarEvent.create(), save via repository,
        // dispatch domain events raised by the aggregate
        throw new Error('Not yet implemented.');
    }
}
