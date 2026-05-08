import { FieldValidator } from "@voltis/modules/Validation/FieldValidator";

// TODO (Phase 2): array of FieldValidator<Item> support, .min/.max length,
// per-item validation with `tags.*.name` dot-notation paths in the ErrorBag,
// and inferred Item[] type flow from the inner field.
export class ArrayField<Item, IsOptional extends boolean = false, IsNullable extends boolean = false>
    extends FieldValidator<Item[], IsOptional, IsNullable>
{
    protected override checkType(value: unknown): string | null
    {
        if (!Array.isArray(value))
        {
            return "Must be an array.";
        }

        return null;
    }
}
