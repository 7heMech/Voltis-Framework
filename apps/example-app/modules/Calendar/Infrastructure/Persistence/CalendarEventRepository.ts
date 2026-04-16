import { Repository } from '@shared/Infrastructure/Persistence/Repository';
import type { CalendarEvent } from '@modules/Calendar/Domain/Entities/CalendarEvent';
import type { CalendarEventRepositoryInterface } from './Contracts/CalendarEventRepositoryInterface';
import { CalendarEventModel } from './Models/CalendarEventModel';

export class CalendarEventRepository
    extends Repository<CalendarEvent, CalendarEventModel>
    implements CalendarEventRepositoryInterface
{
    protected readonly table = 'calendar_events';

    protected toDomain(model: CalendarEventModel): CalendarEvent
    {
        // TODO: implement once CalendarEvent.reconstitute() and value objects are built
        throw new Error('Not yet implemented.');
    }

    protected toModel(entity: CalendarEvent): CalendarEventModel
    {
        // TODO: implement once CalendarEvent value objects are built
        throw new Error('Not yet implemented.');
    }

    // TODO: REMOVE findById, save, delete, all once voltis/database is implemented.
    // These methods are temporary stubs to satisfy CalendarEventRepositoryInterface while
    // the framework database module does not yet exist. Once voltis/database is built and
    // shared/Infrastructure/Persistence/Repository.ts extends the framework base class,
    // these will be provided automatically through the inheritance chain and must be deleted
    // from this file — only toDomain(), toModel(), and the table declaration should remain.

    public async findById(id: string): Promise<CalendarEvent | null>
    {
        throw new Error('Not yet implemented.');
    }

    public async save(event: CalendarEvent): Promise<void>
    {
        throw new Error('Not yet implemented.');
    }

    public async delete(id: string): Promise<void>
    {
        throw new Error('Not yet implemented.');
    }

    public async all(): Promise<CalendarEvent[]>
    {
        throw new Error('Not yet implemented.');
    }
}
