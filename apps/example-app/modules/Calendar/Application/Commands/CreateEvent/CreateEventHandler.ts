import type { CreateEventCommand } from './CreateEventCommand';
import type { CalendarEventRepositoryInterface } from '@modules/Calendar/Infrastructure/Persistence/Contracts/CalendarEventRepositoryInterface';

export class CreateEventHandler
{
    // TODO: constructor(
    //     private readonly repository: CalendarEventRepositoryInterface,
    //     private readonly calendarEventConflictChecker: CalendarEventConflictChecker,
    // ) {}

    public async handle(command: CreateEventCommand): Promise<void>
    {
        // TODO: use CalendarEventConflictChecker to enforce overlap/conflict rules,
        // create CalendarEvent via CalendarEvent.create(), save via repository,
        // then dispatch domain events raised by the aggregate
        throw new Error('Not yet implemented.');
    }
}
