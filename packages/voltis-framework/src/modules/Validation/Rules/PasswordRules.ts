import type { RuleResult, ValidationRule } from "#voltis/modules/Validation/Contracts/ValidationRule";
import { StringPatterns } from "#voltis/modules/Validation/Internal/StringPatterns";

/**
 * Password-strength rules for `PasswordField`. Length minimum is reused
 * from `StringRules.MinLengthRule` (PasswordField pushes that one
 * directly) so this file only contains the password-specific composition
 * checks. Every regex used here lives on the shared `StringPatterns`
 * registry so the whole module's pattern surface stays in one place.
 */

export class LettersRule implements ValidationRule<string>
{
    public readonly name: string = "letters";

    public validate(value: string): RuleResult
    {
        if (!StringPatterns.containsLetter.test(value))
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
        if (!StringPatterns.containsLowercase.test(value) || !StringPatterns.containsUppercase.test(value))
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
        if (!StringPatterns.containsDigit.test(value))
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
        if (!StringPatterns.containsSymbol.test(value))
        {
            return "Must contain at least one symbol.";
        }

        return true;
    }
}
