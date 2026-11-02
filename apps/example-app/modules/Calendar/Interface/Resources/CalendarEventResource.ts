import { Resource } from 'voltis/http';

import type { CalendarEventDTO } from '@modules/Calendar/Application/DTOs/CalendarEventDTO';

// Resource transforms domain data into structured API response shapes.
// Controllers use resources to control exactly what is exposed in responses.
export class CalendarEventResource extends Resource<CalendarEventDTO>
{
    public static readonly displayName: string = 'CalendarEventResource';

    public toJson(event: CalendarEventDTO)
    {
        return {
            id: event.id,
            title: event.title,
            date: event.date,
        };
    }
}
