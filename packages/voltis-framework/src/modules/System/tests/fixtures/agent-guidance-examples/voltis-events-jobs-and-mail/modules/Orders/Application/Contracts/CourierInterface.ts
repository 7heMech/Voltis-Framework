export interface CourierInterface
{
    book(orderId: string, options: { readonly idempotencyKey: string; readonly signal: AbortSignal }): Promise<void>;
    releaseSlot(orderId: string): Promise<void>;
}
