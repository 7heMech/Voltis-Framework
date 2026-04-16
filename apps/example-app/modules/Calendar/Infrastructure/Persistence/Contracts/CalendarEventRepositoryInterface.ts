import type { CalendarEvent } from '@modules/Calendar/Domain/Entities/CalendarEvent';

export interface CalendarEventRepositoryInterface
{
    findById(id: string): Promise<CalendarEvent | null>;
    save(event: CalendarEvent): Promise<void>;
    delete(id: string): Promise<void>;
    all(): Promise<CalendarEvent[]>;
    // TODO: additional query methods as needed (findByDateRange, findByTitle, etc.)
}
