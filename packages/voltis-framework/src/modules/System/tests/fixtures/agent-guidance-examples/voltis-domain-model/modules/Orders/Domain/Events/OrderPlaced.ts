import { DomainEvent } from '@shared/Domain/DomainEvent';

export class OrderPlaced extends DomainEvent
{
    public static override readonly displayName: string = 'OrderPlaced';

    public constructor(
        public readonly orderId: string,
        public readonly customerId: number,
    )
    {
        super();
    }
}
