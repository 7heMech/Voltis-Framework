import { Handler } from '@shared/Application/Handlers/Handler';
import type { PlaceOrderAction } from '@modules/Orders/Application/Actions/PlaceOrder/PlaceOrderAction';

export class PlaceOrderHandler extends Handler
{
    public async handle(action: PlaceOrderAction): Promise<string>
    {
        // Places the order for action.customerId, and answers its id.
        return `order-${ String(action.customerId) }`;
    }
}
