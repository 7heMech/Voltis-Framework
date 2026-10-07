import { DomainException } from 'voltis/exceptions';

// A title the calendar refuses: blank, or longer than the column holds.
export class InvalidEventTitleException extends DomainException
{
    public static override readonly displayName: string = 'InvalidEventTitleException';

    public constructor(reason: string)
    {
        super(`Invalid event title: ${reason}`);
        this.name = 'InvalidEventTitleException';
    }
}
