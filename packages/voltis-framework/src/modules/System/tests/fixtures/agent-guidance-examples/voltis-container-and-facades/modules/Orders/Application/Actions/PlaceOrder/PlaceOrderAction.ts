import type { OrderLineInput } from '@modules/Orders/Domain/Services/OrderPricingPolicy';

export class PlaceOrderAction
{
    public constructor(public readonly customerId: number, public readonly lines: readonly OrderLineInput[]) {}
}
