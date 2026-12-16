/** One line of an order, as the caller sends it. */
export type PlaceOrderLine = {
    readonly sku: string;
    readonly quantity: number;
    readonly unitPrice: number;
};

/** Place an order for a customer. */
export class PlaceOrderAction
{
    public constructor(
        public readonly customerId: number,
        public readonly lines: readonly PlaceOrderLine[],
    )
    {
    }
}
