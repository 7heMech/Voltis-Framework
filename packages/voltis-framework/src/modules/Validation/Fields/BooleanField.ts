import { FieldValidator } from "@voltis/modules/Validation/FieldValidator";

// TODO (Phase 2): full chain — required, optional, nullable, default,
// truthy/falsy coercion, custom. Plus optional string-to-boolean coercion
// for form-encoded payloads.
export class BooleanField<IsOptional extends boolean = false, IsNullable extends boolean = false>
    extends FieldValidator<boolean, IsOptional, IsNullable>
{
    protected override checkType(value: unknown): string | null
    {
        if (typeof value !== "boolean")
        {
            return "Must be a boolean.";
        }

        return null;
    }
}
