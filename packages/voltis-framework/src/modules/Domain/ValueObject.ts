import { StructuralEquality } from "@voltis/modules/Domain/Internal/StructuralEquality";

/**
 * The base for value objects: immutable domain values with no identity,
 * equal whenever their values are.
 *
 *     export class EmailAddress extends ValueObject<string>
 *     {
 *         public static create(value: string): EmailAddress
 *         {
 *             const normalised = value.trim().toLowerCase();
 *
 *             if (EMAIL_PATTERN.test(normalised) === false)
 *             {
 *                 throw new InvalidEmailException(value);
 *             }
 *
 *             return new EmailAddress(normalised);
 *         }
 *
 *         public static reconstitute(value: string): EmailAddress
 *         {
 *             return new EmailAddress(value);   // accepted when it was stored
 *         }
 *     }
 *
 * Validation belongs in `create()`, never in the constructor:
 * `reconstitute()` trusts stored data, so a rule added later can never
 * make rows already stored unloadable.
 */
export abstract class ValueObject<ValueType>
{
    protected readonly value: ValueType;

    protected constructor(value: ValueType)
    {
        this.value = value;
    }

    public getValue(): ValueType
    {
        return this.value;
    }

    /**
     * Whether `other` is the same value: the same class, compared by
     * reference, wrapping a structurally equal value.
     */
    public equals(other: ValueObject<ValueType>): boolean
    {
        return this.constructor === other.constructor
            && StructuralEquality.equals(this.value, other.value);
    }
}
