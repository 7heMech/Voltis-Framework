import type { CalendarEvent } from '@modules/Calendar/Domain/Entities/CalendarEvent';

export class IcsFileExporter
{
    public export(events: CalendarEvent[]): string
    {
        // TODO: generate ICS file content from the provided events
        throw new Error('Not yet implemented.');
    }
}
