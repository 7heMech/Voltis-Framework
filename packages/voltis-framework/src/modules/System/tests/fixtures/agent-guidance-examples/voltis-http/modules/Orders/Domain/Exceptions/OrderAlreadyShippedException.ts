import { DomainException } from 'voltis/exceptions';

export class OrderAlreadyShippedException extends DomainException
{
    public constructor(orderId: number)
    {
        super(`Order ${orderId} has shipped, so it can no longer be changed.`);
        this.name = 'OrderAlreadyShippedException';
    }
}
