import { Identity } from 'voltis/domain';
import { AggregateRoot } from '@shared/Domain/AggregateRoot';
import type { OrderLine } from '@modules/Orders/Domain/Entities/OrderLine';

export class Order extends AggregateRoot<string>
{
    private constructor(
        identity: Identity<string>,
        private readonly customerId: number,
        private readonly status: string,
        private readonly lines: OrderLine[],
    )
    {
        super(identity);
    }

    public static place(customerId: number, lines: OrderLine[]): Order
    {
        return new Order(Identity.uuid(), customerId, 'placed', lines);
    }

    public static reconstitute(id: string, customerId: number, status: string, lines: OrderLine[]): Order
    {
        return new Order(Identity.of(id), customerId, status, lines);
    }

    public getCustomerId(): number
    {
        return this.customerId;
    }

    public getStatus(): string
    {
        return this.status;
    }

    public getLines(): OrderLine[]
    {
        return this.lines;
    }
}
