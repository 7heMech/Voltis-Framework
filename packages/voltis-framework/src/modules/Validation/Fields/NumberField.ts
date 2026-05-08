import { FieldValidator } from "@voltis/modules/Validation/FieldValidator";

// TODO (Phase 2): full chain — required, optional, nullable, default,
// min, max, integer, positive, negative, between, multipleOf, custom.
// Plus inferred-type narrowing for the discriminated min/max integer/float
// branches.
export class NumberField<IsOptional extends boolean = false, IsNullable extends boolean = false>
    extends FieldValidator<number, IsOptional, IsNullable>
{
    protected override checkType(value: unknown): string | null
    {
        if (typeof value !== "number" || Number.isNaN(value))
        {
            return "Must be a number.";
        }

        return null;
    }
}
