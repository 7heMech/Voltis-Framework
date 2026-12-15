import { ValueObject } from '@shared/Domain/ValueObject';

export class Money extends ValueObject<number>
{
    public static create(minorUnits: number): Money
    {
        return new Money(minorUnits);
    }
}
