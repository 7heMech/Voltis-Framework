import { FieldValidator } from "#voltis/modules/Validation/FieldValidator";

/**
 * Chainable enum field validator. Accepts a `readonly` array of allowed
 * literal values; the inferred output is the union of those literals
 * (e.g. `'admin' | 'user'`), not just `string`.
 *
 * ```ts
 * v.enum(['admin', 'user', 'guest'] as const)
 * // Output type: 'admin' | 'user' | 'guest'
 * ```
 */
export class EnumField<Allowed extends string, IsOptional extends boolean = false, IsNullable extends boolean = false>
    extends FieldValidator<Allowed, IsOptional, IsNullable>
{
    private readonly allowedValues: readonly Allowed[];

    public constructor(allowedValues: readonly Allowed[])
    {
        super();
        this.allowedValues = allowedValues;
    }

    public required(): EnumField<Allowed, false, IsNullable>
    {
        this.markRequired();
        return this as unknown as EnumField<Allowed, false, IsNullable>;
    }

    public optional(): EnumField<Allowed, true, IsNullable>
    {
        this.markOptional();
        return this as unknown as EnumField<Allowed, true, IsNullable>;
    }

    public nullable(): EnumField<Allowed, IsOptional, true>
    {
        this.nullableField = true;
        return this as unknown as EnumField<Allowed, IsOptional, true>;
    }

    public nullish(): EnumField<Allowed, true, true>
    {
        this.markNullish();
        return this as unknown as EnumField<Allowed, true, true>;
    }

    public default(value: Allowed): EnumField<Allowed, false, IsNullable>
    {
        this.markDefault(value);
        return this as unknown as EnumField<Allowed, false, IsNullable>;
    }

    protected override checkType(value: unknown): string | null
    {
        if (typeof value !== "string" || !this.allowedValues.includes(value as Allowed))
        {
            return `The :attribute field must be one of: ${this.allowedValues.join(", ")}.`;
        }

        return null;
    }

    protected override cloneEmpty(): EnumField<Allowed, IsOptional, IsNullable>
    {
        return new EnumField<Allowed, IsOptional, IsNullable>(this.allowedValues);
    }
}
