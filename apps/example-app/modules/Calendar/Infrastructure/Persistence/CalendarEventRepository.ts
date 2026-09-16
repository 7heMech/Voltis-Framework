import { Repository } from '@shared/Infrastructure/Persistence/Repository';
import { calendarEvents } from '@modules/Calendar/Infrastructure/Persistence/Schema/CalendarEventsTable';
import type { CalendarEvent } from '@modules/Calendar/Domain/Entities/CalendarEvent';
import type { CalendarEventRepositoryInterface } from './Contracts/CalendarEventRepositoryInterface';
import type { InferRow } from 'voltis/database';

/**
 * The calendar_events row as the declaration infers it — the
 * persistence shape this repository translates to and from.
 */
type CalendarEventRow = InferRow<typeof calendarEvents>;

export class CalendarEventRepository
    extends Repository<CalendarEvent, CalendarEventRow>
    implements CalendarEventRepositoryInterface
{
    protected readonly table = calendarEvents;

    protected toDomain(row: CalendarEventRow): CalendarEvent
    {
        // TODO: implement once CalendarEvent.reconstitute() and value objects are built
        throw new Error('Not yet implemented.');
    }

    protected toRow(entity: CalendarEvent): CalendarEventRow
    {
        // TODO: implement once CalendarEvent value objects are built
        throw new Error('Not yet implemented.');
    }

    // TODO: REMOVE findById, save, delete, all once the ORM phase ships the framework's repository base.
    // These methods are temporary stubs to satisfy CalendarEventRepositoryInterface while
    // that base does not yet exist. Once it does and shared/Infrastructure/Persistence/Repository.ts
    // extends it, these will be provided automatically through the inheritance chain and must be
    // deleted from this file — only toDomain(), toRow(), and the table reference should remain.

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
