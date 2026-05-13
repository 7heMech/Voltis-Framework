import { FieldValidator } from "@voltis/modules/Validation/FieldValidator";

/**
 * Stub phone field. Reserves `v.phone()` and the chain shape; the
 * actual format validation lands later.
 */
export class PhoneField<IsOptional extends boolean = false, IsNullable extends boolean = false>
    extends FieldValidator<string, IsOptional, IsNullable>
{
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

    public country(_isoCountryCode: string): this
    {
        throw new Error("PhoneField.country() is not yet implemented; phone validation is on the deferred list.");
    }

    public e164(): this
    {
        throw new Error("PhoneField.e164() is not yet implemented; phone validation is on the deferred list.");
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
