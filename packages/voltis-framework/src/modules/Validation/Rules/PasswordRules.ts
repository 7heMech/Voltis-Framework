import type { RuleResult, ValidationRule } from "@voltis/modules/Validation/Contracts/ValidationRule";

/**
 * Password-strength rules for `PasswordField`. Length minimum is reused
 * from `StringRules.MinLengthRule` (PasswordField pushes that one
 * directly) so this file only contains the password-specific composition
 * checks.
 */

export class LettersRule implements ValidationRule<string>
{
    public readonly name: string = "letters";

    public validate(value: string): RuleResult
    {
        if (!/[a-zA-Z]/.test(value))
        {
            return "Must contain at least one letter.";
        }

        return true;
    }
}

export class MixedCaseRule implements ValidationRule<string>
{
    public readonly name: string = "mixedCase";

    public validate(value: string): RuleResult
    {
        if (!/[a-z]/.test(value) || !/[A-Z]/.test(value))
        {
            return "Must contain both upper and lower case letters.";
        }

        return true;
    }
}

export class NumbersInPasswordRule implements ValidationRule<string>
{
    public readonly name: string = "numbers";

    public validate(value: string): RuleResult
    {
        if (!/[0-9]/.test(value))
        {
            return "Must contain at least one digit.";
        }

        return true;
    }
}

export class SymbolsRule implements ValidationRule<string>
{
    public readonly name: string = "symbols";

    public validate(value: string): RuleResult
    {
        if (!/[^a-zA-Z0-9\s]/.test(value))
        {
            return "Must contain at least one symbol.";
        }

        return true;
    }
}
