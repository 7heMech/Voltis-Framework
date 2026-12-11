import { Job } from "#voltis/modules/Application/Job";
import { RefundDeclinedException } from "../Exceptions/RefundDeclinedException";

// A job whose every run is declined, so a suite can see which exception
// handlers decide its failure.
export class RefundPaymentJob extends Job<{ readonly refundId: string }>
{
    public async handle(): Promise<void>
    {
        throw new RefundDeclinedException(`The card issuer declined refund ${this.payload.refundId}.`);
    }
}
