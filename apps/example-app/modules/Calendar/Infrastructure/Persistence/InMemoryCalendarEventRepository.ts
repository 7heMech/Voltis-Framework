import type { CalendarEvent } from '@modules/Calendar/Domain/Entities/CalendarEvent';
import type { CalendarEventRepositoryInterface } from './Contracts/CalendarEventRepositoryInterface';

// In-memory implementation for testing and local development.
// Implements CalendarEventRepositoryInterface directly — no database infrastructure needed.
export class InMemoryCalendarEventRepository implements CalendarEventRepositoryInterface
{
    private readonly store = new Map<string, CalendarEvent>();

    public async findById(id: string): Promise<CalendarEvent | null>
    {
        // TODO: implement — return this.store.get(id) ?? null once CalendarEvent.getId() is available
        return null;
    }

    public async save(event: CalendarEvent): Promise<void>
    {
        // TODO: implement — this.store.set(event.getId(), event) once CalendarEvent.getId() is available
    }

    public async delete(id: string): Promise<void>
    {
        this.store.delete(id);
    }

    public async all(): Promise<CalendarEvent[]>
    {
        // TODO: implement — return Array.from(this.store.values())
        return [];
    }
}
