export type PlaceOrderLine = {
    readonly sku: string;
    readonly quantity: number;
};

export class PlaceOrderAction
{
    public constructor(
        public readonly customerId: number,
        public readonly lines: readonly PlaceOrderLine[],
    )
    {
    }
}
