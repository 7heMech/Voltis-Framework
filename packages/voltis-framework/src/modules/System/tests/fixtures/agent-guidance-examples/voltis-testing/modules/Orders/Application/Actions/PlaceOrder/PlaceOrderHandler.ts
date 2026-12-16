import { Handler } from '@shared/Application/Handlers/Handler';
import type { OrderRepositoryInterface } from '@modules/Orders/Application/Contracts/OrderRepositoryInterface';
import { Order } from '@modules/Orders/Domain/Entities/Order';
import { OrderLine } from '@modules/Orders/Domain/Entities/OrderLine';
import type { PlaceOrderAction } from './PlaceOrderAction';

export class PlaceOrderHandler extends Handler
{
    public constructor(private readonly orders: OrderRepositoryInterface)
    {
        super();
    }

    public async handle(action: PlaceOrderAction): Promise<string>
    {
        const order = Order.place(action.customerId, action.lines.map((line) => OrderLine.create(line.sku, line.quantity)));

        this.orders.stage(order);
        await this.commit();

        return order.getId();
    }
}
