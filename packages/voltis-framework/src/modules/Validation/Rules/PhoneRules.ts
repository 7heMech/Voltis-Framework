import type { RuleResult, ValidationRule } from "@voltis/modules/Validation/Contracts/ValidationRule";

/**
 * Stub rule for phone-number validation. Real implementation is
 * deferred — the format space is large (E.164, country-specific
 * variants, mobile vs landline distinctions) and warrants a focused
 * pass with an established library or a curated rule set.
 */
export class PhoneRule implements ValidationRule<string>
{
    public readonly name: string = "phone";

    public configure(_parameters: Record<string, unknown>): void
    {
    }

    public validate(): RuleResult
    {
        throw new Error("PhoneRule is not yet implemented; phone validation is on the deferred list.");
    }
}
