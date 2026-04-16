export abstract class ValueObject<ValueType>
{
    public constructor(protected readonly value: ValueType)
    {
        this.validate(value);
    }

    public getValue(): ValueType
    {
        return this.value;
    }

    public equals(other: ValueObject<ValueType>): boolean
    {
        return this.value === other.value;
        // TODO: deep equality — for value objects wrapping non-primitive types (objects, arrays),
        // === will not compare by structural value. Implement a deep equality check when needed.
    }

    protected abstract validate(value: ValueType): void;
}
