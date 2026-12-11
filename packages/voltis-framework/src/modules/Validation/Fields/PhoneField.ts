import { FieldValidator } from "#voltis/modules/Validation/FieldValidator";
import { PhoneFieldNotSupportedError } from "#voltis/modules/Validation/Fields/Errors/PhoneFieldNotSupportedError";

/**
 * TODO:
 * The field `v.phone()` returns once phone-number validation is
 * supported. Until then, building one throws
 * `PhoneFieldNotSupportedError`, so no schema can take a value as a
 * phone number without checking it. The class keeps the presence
 * methods every field has, so code written against it type-checks and
 * then fails with that error rather than with a missing method.
 */
export class PhoneField<IsOptional extends boolean = false, IsNullable extends boolean = false>
    extends FieldValidator<string, IsOptional, IsNullable>
{
    public constructor()
    {
        super();
        throw new PhoneFieldNotSupportedError();
    }

    public required(): PhoneField<false, IsNullable>
    {
        this.markRequired();
        return this as unknown as PhoneField<false, IsNullable>;
    }

    public optional(): PhoneField<true, IsNullable>
    {
        this.markOptional();
        return this as unknown as PhoneField<true, IsNullable>;
    }

    public nullable(): PhoneField<IsOptional, true>
    {
        this.nullableField = true;
        return this as unknown as PhoneField<IsOptional, true>;
    }

    public nullish(): PhoneField<true, true>
    {
        this.markNullish();
        return this as unknown as PhoneField<true, true>;
    }

    protected override checkType(value: unknown): string | null
    {
        if (typeof value !== "string")
        {
            return "The :attribute field must be a string.";
        }

        return null;
    }

    protected override cloneEmpty(): PhoneField<IsOptional, IsNullable>
    {
        return new PhoneField<IsOptional, IsNullable>();
    }
}
