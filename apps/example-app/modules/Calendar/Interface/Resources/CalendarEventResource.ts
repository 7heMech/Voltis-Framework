import { Resource } from 'voltis/http';

import type { CalendarEventDTO } from '@modules/Calendar/Application/DTOs/CalendarEventDTO';
import type { CalendarEventJson } from '@modules/Calendar/Interface/Resources/CalendarEventJson';

// Resource transforms domain data into structured API response shapes.
// Controllers use resources to control exactly what is exposed in responses.
export class CalendarEventResource extends Resource<CalendarEventDTO>
{
    public static readonly displayName: string = 'CalendarEventResource';

    public toJson(event: CalendarEventDTO): CalendarEventJson
    {
        return {
            id: event.id,
            title: event.title,
            date: event.date,
        };
    }
}
