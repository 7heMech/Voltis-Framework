import { Repository } from '@shared/Infrastructure/Persistence/Repository';
import type { CalendarEvent } from '@modules/Calendar/Domain/Entities/CalendarEvent';
import type { CalendarEventRepositoryInterface } from './Contracts/CalendarEventRepositoryInterface';
import { CalendarEventModel } from './Models/CalendarEventModel';

export class InMemoryCalendarEventRepository
    extends Repository<CalendarEvent, CalendarEventModel>
    implements CalendarEventRepositoryInterface
{
    protected readonly table = 'calendar_events';

    private readonly store = new Map<string, CalendarEventModel>();

    protected toDomain(model: CalendarEventModel): CalendarEvent
    {
        // TODO: implement once CalendarEvent.reconstitute() is built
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
    // from this file — only toDomain(), toModel(), the table declaration, and the store
    // Map should remain. The store Map also becomes unnecessary when the real repo is used.

    public async findById(id: string): Promise<CalendarEvent | null>
    {
        // TODO: implement
        return null;
    }

    public async save(event: CalendarEvent): Promise<void>
    {
        // TODO: implement
    }

    public async delete(id: string): Promise<void>
    {
        this.store.delete(id);
    }

    public async all(): Promise<CalendarEvent[]>
    {
        // TODO: implement
        return [];
    }
}
