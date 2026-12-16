import { Identity } from 'voltis/domain';
import { AggregateRoot } from '@shared/Domain/AggregateRoot';
import type { OrderLine } from '@modules/Orders/Domain/Entities/OrderLine';

export type OrderStatus = 'placed' | 'cancelled';

export class Order extends AggregateRoot<string>
{
    private constructor(identity: Identity<string>, private readonly customerId: number, private status: OrderStatus, private readonly lines: OrderLine[])
    {
        super(identity);
    }

    public static place(customerId: number, lines: readonly OrderLine[]): Order
    {
        return new Order(Identity.uuid(), customerId, 'placed', [...lines]);
    }
}
