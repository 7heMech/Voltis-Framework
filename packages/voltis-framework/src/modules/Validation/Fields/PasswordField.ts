import { FieldValidator, type FieldValueViolation } from "#voltis/modules/Validation/FieldValidator";
import { StringLengthCeiling } from "#voltis/modules/Validation/Internal/StringLengthCeiling";
import type { LengthRuleOptions } from "#voltis/modules/Validation/LengthUnit";
import {
    LettersRule,
    MixedCaseRule,
    NumbersInPasswordRule,
    SymbolsRule,
} from "#voltis/modules/Validation/Rules/PasswordRules";
import { MinLengthRule } from "#voltis/modules/Validation/Rules/StringRules";

/**
 * Chainable password field validator. Conceptually a string field with
 * extra composition checks — implementation lives in its own subclass
 * so the chain reads naturally and so future password-only behaviour
 * (rate limiting on attempts, breached-password lookups, etc.) can be
 * added without leaking into `StringField`.
 *
 * Before any rule runs, the value is held to the framework's
 * `validation.maxStringLength`, as a string field with no `.max(n)` is
 * (see `StringLengthCeiling`).
 */
export class PasswordField<IsOptional extends boolean = false, IsNullable extends boolean = false>
    extends FieldValidator<string, IsOptional, IsNullable>
{
    public required(): PasswordField<false, IsNullable>
    {
        this.markRequired();
        return this as unknown as PasswordField<false, IsNullable>;
    }

    public optional(): PasswordField<true, IsNullable>
    {
        this.markOptional();
        return this as unknown as PasswordField<true, IsNullable>;
    }

    public nullable(): PasswordField<IsOptional, true>
    {
        this.nullableField = true;
        return this as unknown as PasswordField<IsOptional, true>;
    }

    public nullish(): PasswordField<true, true>
    {
        this.markNullish();
        return this as unknown as PasswordField<true, true>;
    }

    public default(value: string): PasswordField<false, IsNullable>
    {
        this.markDefault(value);
        return this as unknown as PasswordField<false, IsNullable>;
    }

    /**
     * Minimum password length. The optional second argument picks
     * the counting unit — see `LengthUnit` for the four available
     * units and when each is the right choice. Default is
     * `LengthUnit.CodePoints` so a four-emoji password counts as 4
     * (not 8) — the default itself lives on `MinLengthRule`'s
     * constructor so every caller resolves it identically.
     */
    public min(minimum: number, options?: LengthRuleOptions): this
    {
        this.pushRule(new MinLengthRule(minimum, options?.lengthUnit));
        return this;
    }

    public letters(): this
    {
        this.pushRule(new LettersRule());
        return this;
    }

    public mixedCase(): this
    {
        this.pushRule(new MixedCaseRule());
        return this;
    }

    public numbers(): this
    {
        this.pushRule(new NumbersInPasswordRule());
        return this;
    }

    public symbols(): this
    {
        this.pushRule(new SymbolsRule());
        return this;
    }

    protected override checkType(value: unknown): string | null
    {
        if (typeof value !== "string")
        {
            return "The :attribute field must be a string.";
        }

        return null;
    }

    protected override findSizeViolation(value: string): FieldValueViolation | null
    {
        return StringLengthCeiling.findViolation(value, { maxBytes: null, declaredMaximumLength: null });
    }

    protected override cloneEmpty(): PasswordField<IsOptional, IsNullable>
    {
        return new PasswordField<IsOptional, IsNullable>();
    }
}
