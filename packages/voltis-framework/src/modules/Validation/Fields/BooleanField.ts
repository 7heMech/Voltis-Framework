import { FieldValidator } from "@voltis/modules/Validation/FieldValidator";

/**
 * Chainable boolean field validator.
 *
 * Strictly checks for raw `boolean` values — no truthy/falsy or
 * string-to-boolean coercion. Form-encoded payloads that send `"true"`
 * or `"1"` should be normalised in `RequestValidation.prepare(...)`.
 */
export class BooleanField<IsOptional extends boolean = false, IsNullable extends boolean = false>
    extends FieldValidator<boolean, IsOptional, IsNullable>
{
    public required(): BooleanField<false, IsNullable>
    {
        this.markRequired();
        return this as unknown as BooleanField<false, IsNullable>;
    }

    public optional(): BooleanField<true, IsNullable>
    {
        this.markOptional();
        return this as unknown as BooleanField<true, IsNullable>;
    }

    public nullable(): BooleanField<IsOptional, true>
    {
        this.nullableField = true;
        return this as unknown as BooleanField<IsOptional, true>;
    }

    public nullish(): BooleanField<true, true>
    {
        this.markNullish();
        return this as unknown as BooleanField<true, true>;
    }

    public default(value: boolean): BooleanField<false, IsNullable>
    {
        this.markDefault(value);
        return this as unknown as BooleanField<false, IsNullable>;
    }

    protected override checkType(value: unknown): string | null
    {
        if (typeof value !== "boolean")
        {
            return "The :attribute field must be a boolean.";
        }

        return null;
    }

    protected override cloneEmpty(): BooleanField<IsOptional, IsNullable>
    {
        return new BooleanField<IsOptional, IsNullable>();
    }
}
