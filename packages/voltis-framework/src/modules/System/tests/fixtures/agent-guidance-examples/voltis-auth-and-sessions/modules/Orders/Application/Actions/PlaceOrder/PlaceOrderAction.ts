import type { AuthUserId } from 'voltis/auth';

export class PlaceOrderAction
{
    public constructor(
        public readonly customerId: AuthUserId,
        public readonly coupon: string | null,
    )
    {
    }
}
