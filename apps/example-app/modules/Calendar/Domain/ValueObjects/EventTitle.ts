import { ValueObject } from '@shared/Domain/ValueObject';

export class EventTitle extends ValueObject<string>
{
    protected validate(value: string): void
    {
        if (!value || value.trim().length === 0)
        {
            throw new Error('EventTitle cannot be empty.');
        }

        if (value.length > 255)
        {
            throw new Error('EventTitle cannot exceed 255 characters.');
        }
    }
}
