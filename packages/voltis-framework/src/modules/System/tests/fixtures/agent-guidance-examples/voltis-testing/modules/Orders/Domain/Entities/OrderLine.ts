import { Identity } from 'voltis/domain';
import { Entity } from '@shared/Domain/Entity';

export class OrderLine extends Entity<string>
{
    private constructor(identity: Identity<string>, private readonly sku: string, private readonly quantity: number)
    {
        super(identity);
    }

    public static create(sku: string, quantity: number): OrderLine
    {
        return new OrderLine(Identity.uuid(), sku, quantity);
    }

    public static reconstitute(id: string, sku: string, quantity: number): OrderLine
    {
        return new OrderLine(Identity.of(id), sku, quantity);
    }

    public getSku(): string
    {
        return this.sku;
    }

    public getQuantity(): number
    {
        return this.quantity;
    }
}
