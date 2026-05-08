import type { RuleResult, ValidationRule } from "@voltis/modules/Validation/Contracts/ValidationRule";

/**
 * Default English messages for the built-in string rules.
 *
 * Phase 1: these are field-relative ("Must be at least N characters") and
 * read naturally inside `errors: { name: ['...'] }`. Phase 2 will introduce
 * placeholder substitution (`:min`, `:max`, `:attribute`) for richer
 * Laravel-style templating.
 */

export class MinLengthRule implements ValidationRule<string>
{
    public readonly name: string = "min";
    private readonly minimum: number;

    public constructor(minimum: number)
    {
        this.minimum = minimum;
    }

    public validate(value: string): RuleResult
    {
        if (value.length < this.minimum)
        {
            return `Must be at least ${this.minimum} characters.`;
        }

        return true;
    }
}

export class MaxLengthRule implements ValidationRule<string>
{
    public readonly name: string = "max";
    private readonly maximum: number;

    public constructor(maximum: number)
    {
        this.maximum = maximum;
    }

    public validate(value: string): RuleResult
    {
        if (value.length > this.maximum)
        {
            return `Must be no more than ${this.maximum} characters.`;
        }

        return true;
    }
}

/**
 * Pragmatic email validator — matches the well-known HTML5 `<input type="email">`
 * regex (per WHATWG). Phase 2 may add a stricter RFC 5321 mode behind a
 * `.strictEmail()` chain method.
 */
const EMAIL_PATTERN: RegExp = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

export class EmailRule implements ValidationRule<string>
{
    public readonly name: string = "email";

    public validate(value: string): RuleResult
    {
        if (!EMAIL_PATTERN.test(value))
        {
            return "Must be a valid email address.";
        }

        return true;
    }
}

export class MatchesRule implements ValidationRule<string>
{
    public readonly name: string = "matches";
    private readonly pattern: RegExp;
    private readonly customMessage: string | null;

    public constructor(pattern: RegExp, customMessage: string | null = null)
    {
        this.pattern = pattern;
        this.customMessage = customMessage;
    }

    public validate(value: string): RuleResult
    {
        if (!this.pattern.test(value))
        {
            return this.customMessage ?? "Format is invalid.";
        }

        return true;
    }
}
