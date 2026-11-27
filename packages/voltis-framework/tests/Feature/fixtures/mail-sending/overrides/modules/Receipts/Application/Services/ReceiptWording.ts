// Composed over `minimal-app` as `modules/Receipts/Application/Services/ReceiptWording.ts`.

/**
 * The words a receipt is written in. The mail class takes it through
 * its constructor, so a receipt sent from a request, from a queued
 * delivery and from a command each shows that the container built the
 * mail with its dependency.
 */
export class ReceiptWording
{
    public static readonly displayName: string = "ReceiptWording";

    public headingFor(orderNumber: string): string
    {
        return `Receipt for order ${orderNumber}`;
    }
}
