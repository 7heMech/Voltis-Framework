export type OrderLineInput = { readonly sku: string; readonly quantity: number; readonly unitPriceInPence: number };

export class OrderPricingPolicy
{
    public totalFor(_lines: readonly OrderLineInput[]): number
    {
        return 0;
    }
}
