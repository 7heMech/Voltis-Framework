import { Identity } from 'voltis/domain';
import { AggregateRoot } from '@shared/Domain/AggregateRoot';

export class Order extends AggregateRoot<string>
{
    public static place(_customerId: number, _totalInPence: number): Order
    {
        return new Order(Identity.uuid());
    }
}
