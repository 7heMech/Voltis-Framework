import { DomainException } from 'voltis/exceptions';

export class DeliveryDateInPastException extends DomainException
{
    public static override readonly displayName: string = 'DeliveryDateInPastException';

    public constructor(date: string)
    {
        super(`The delivery date ${date} has passed.`);
        this.name = 'DeliveryDateInPastException';
    }
}
