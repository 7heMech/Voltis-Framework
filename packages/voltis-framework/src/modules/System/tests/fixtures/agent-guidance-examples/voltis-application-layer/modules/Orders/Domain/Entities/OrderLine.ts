import { Identity } from 'voltis/domain';
import { Entity } from '@shared/Domain/Entity';
import type { Money } from '@modules/Orders/Domain/ValueObjects/Money';
import type { Sku } from '@modules/Orders/Domain/ValueObjects/Sku';

export class OrderLine extends Entity<string>
{
    private constructor(identity: Identity<string>, private readonly sku: Sku, private readonly quantity: number, private readonly unitPrice: Money)
    {
        super(identity);
    }

    public static create(sku: Sku, quantity: number, unitPrice: Money): OrderLine
    {
        return new OrderLine(Identity.uuid(), sku, quantity, unitPrice);
    }
}
