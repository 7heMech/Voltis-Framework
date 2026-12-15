import { DomainEvent } from '@shared/Domain/DomainEvent';

export class OrderPlaced extends DomainEvent
{
    public constructor(public readonly orderId: string, public readonly customerId: number)
    {
        super();
    }
}
