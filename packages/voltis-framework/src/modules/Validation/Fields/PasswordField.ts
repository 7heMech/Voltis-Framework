import { FieldValidator } from "@voltis/modules/Validation/FieldValidator";

// TODO (Phase 2): full Laravel-inspired password chain — .min(n), .letters(),
// .mixedCase(), .numbers(), .symbols(). NOT the "uncompromised" remote-API
// check — that is intentionally out of scope.
export class PasswordField<IsOptional extends boolean = false, IsNullable extends boolean = false>
    extends FieldValidator<string, IsOptional, IsNullable>
{
    protected override checkType(value: unknown): string | null
    {
        if (typeof value !== "string")
        {
            return "Must be a string.";
        }

        return null;
    }
}
