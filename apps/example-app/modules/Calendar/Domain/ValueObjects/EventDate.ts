import { ValueObject } from '@shared/Domain/ValueObject';

export class EventDate extends ValueObject<Date>
{
    protected validate(value: Date): void
    {
        if (!(value instanceof Date) || isNaN(value.getTime()))
        {
            throw new Error('EventDate must be a valid date.');
        }
    }

    public toISO(): string
    {
        return this.value.toISOString();
    }
}
