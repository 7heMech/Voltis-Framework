import type { LocalDateTime } from 'voltis/datetime';

import { ValueObject } from '@shared/Domain/ValueObject';

// The event's date and time as calendar_events.date stores it: a timestamp
// without a time zone, which the database layer reads as a LocalDateTime.
export class EventDate extends ValueObject<LocalDateTime>
{
    // No rule to check: a LocalDateTime is valid by construction.
    public static create(value: LocalDateTime): EventDate
    {
        return new EventDate(value);
    }

    public static reconstitute(value: LocalDateTime): EventDate
    {
        return new EventDate(value);
    }

    public toIso(): string
    {
        return this.value.toIso();
    }
}
