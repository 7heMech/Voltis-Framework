import { ValueObject } from '@shared/Domain/ValueObject';

export class Sku extends ValueObject<string>
{
    public static create(value: string): Sku
    {
        return new Sku(value);
    }
}
