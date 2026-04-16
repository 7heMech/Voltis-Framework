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
        // TODO: implement proper structural equality.
        // === only works correctly for primitive wrapped types (string, number, boolean).
        // Value objects wrapping reference types (e.g. Date, object, array) will compare by identity,
        // not by value — violating the value object contract that two instances with the same value are equal.
        // Replace with a deep equality implementation (e.g. JSON.stringify or a recursive comparison utility)
        // once the framework provides a shared equality helper.
        return this.value === other.value;
    }

    protected abstract validate(value: ValueType): void;
}
