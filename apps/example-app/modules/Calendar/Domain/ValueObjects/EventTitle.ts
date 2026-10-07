import { ValueObject } from '@shared/Domain/ValueObject';
import { InvalidEventTitleException } from '@modules/Calendar/Domain/Exceptions/InvalidEventTitleException';

export class EventTitle extends ValueObject<string>
{
    // The calendar_events.title column is varchar(255), which counts
    // characters (code points), not UTF-16 code units.
    private static readonly MAXIMUM_CODE_POINTS: number = 255;

    public static create(value: string): EventTitle
    {
        if (value.trim().length === 0)
        {
            throw new InvalidEventTitleException('it cannot be blank.');
        }

        if (Array.from(value).length > EventTitle.MAXIMUM_CODE_POINTS)
        {
            throw new InvalidEventTitleException(`it cannot exceed ${EventTitle.MAXIMUM_CODE_POINTS} characters.`);
        }

        return new EventTitle(value);
    }

    public static reconstitute(value: string): EventTitle
    {
        return new EventTitle(value);
    }
}
