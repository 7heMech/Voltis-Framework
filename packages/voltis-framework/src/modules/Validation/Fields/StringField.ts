import { FieldValidator } from "@voltis/modules/Validation/FieldValidator";
import {
    EmailRule,
    MatchesRule,
    MaxLengthRule,
    MinLengthRule,
} from "@voltis/modules/Validation/Rules/StringRules";

/**
 * Chainable string field validator.
 *
 * Every chain method returns `this` (re-typed via the IsOptional/IsNullable
 * generics where appropriate) so the entire chain stays a single instance.
 * The unsafe casts on the `optional`/`nullable`/`required` returns are
 * deliberate: they are the boundary where compile-time presence flags flow
 * into the inferred output shape via `InferSchema`. The runtime contract
 * (the field's `optionalField`/`nullableField` instance state) is what
 * actually drives validation behaviour.
 */
export class StringField<IsOptional extends boolean = false, IsNullable extends boolean = false>
    extends FieldValidator<string, IsOptional, IsNullable>
{
    public required(): StringField<false, IsNullable>
    {
        this.optionalField = false;
        return this as unknown as StringField<false, IsNullable>;
    }

    public optional(): StringField<true, IsNullable>
    {
        this.optionalField = true;
        return this as unknown as StringField<true, IsNullable>;
    }

    public nullable(): StringField<IsOptional, true>
    {
        this.nullableField = true;
        return this as unknown as StringField<IsOptional, true>;
    }

    /**
     * Provide a default value used when the input field is missing. The
     * resulting field is always emitted in the validated payload, so
     * `IsOptional` is forced to `false` regardless of prior state.
     */
    public default(value: string): StringField<false, IsNullable>
    {
        this.defaultValue = value;
        this.hasDefaultValue = true;
        this.optionalField = false;
        return this as unknown as StringField<false, IsNullable>;
    }

    public min(minimum: number): this
    {
        this.pushRule(new MinLengthRule(minimum));
        return this;
    }

    public max(maximum: number): this
    {
        this.pushRule(new MaxLengthRule(maximum));
        return this;
    }

    public email(): this
    {
        this.pushRule(new EmailRule());
        return this;
    }

    public matches(pattern: RegExp, message?: string): this
    {
        this.pushRule(new MatchesRule(pattern, message ?? null));
        return this;
    }

    /**
     * Run an inline custom check against the parsed string. Return `true`
     * to pass, or a string message to fail.
     */
    public custom(validator: (value: string) => true | string): this
    {
        this.customValidator = validator;
        return this;
    }

    protected override checkType(value: unknown): string | null
    {
        if (typeof value !== "string")
        {
            return "Must be a string.";
        }

        return null;
    }
}
