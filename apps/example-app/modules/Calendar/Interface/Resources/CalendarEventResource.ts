import type { CalendarEventDTO } from '@modules/Calendar/Application/DTOs/CalendarEventDTO';

// Resource transforms domain data into structured API response shapes.
// Controllers use resources to control exactly what is exposed in responses.
// TODO: extend Resource base class from voltis/http once it exists

export class CalendarEventResource
{
    public static from(dto: CalendarEventDTO): object
    {
        return {
            id: dto.id,
            title: dto.title,
            date: dto.date,
        };
    }

    public static collection(dtos: CalendarEventDTO[]): object[]
    {
        return dtos.map(dto => CalendarEventResource.from(dto));
    }
}
