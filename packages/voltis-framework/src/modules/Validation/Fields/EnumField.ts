import { FieldValidator } from "@voltis/modules/Validation/FieldValidator";

// TODO (Phase 2): chain methods, type-narrowing into the literal-union
// Output, and integration with `as const` enum-style objects.
export class EnumField<Allowed extends string, IsOptional extends boolean = false, IsNullable extends boolean = false>
    extends FieldValidator<Allowed, IsOptional, IsNullable>
{
    private readonly allowedValues: readonly Allowed[];

    public constructor(allowedValues: readonly Allowed[])
    {
        super();
        this.allowedValues = allowedValues;
    }

    protected override checkType(value: unknown): string | null
    {
        if (typeof value !== "string" || !this.allowedValues.includes(value as Allowed))
        {
            return `Must be one of: ${this.allowedValues.join(", ")}.`;
        }

        return null;
    }
}
