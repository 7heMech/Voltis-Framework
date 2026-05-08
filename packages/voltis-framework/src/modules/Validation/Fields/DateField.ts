import { FieldValidator } from "@voltis/modules/Validation/FieldValidator";

// TODO (Phase 2): chain methods (.before, .after, .between), ISO-8601
// string-to-Date coercion, configurable timezone handling.
export class DateField<IsOptional extends boolean = false, IsNullable extends boolean = false>
    extends FieldValidator<Date, IsOptional, IsNullable>
{
    protected override checkType(value: unknown): string | null
    {
        if (!(value instanceof Date) || Number.isNaN(value.getTime()))
        {
            return "Must be a valid date.";
        }

        return null;
    }
}
