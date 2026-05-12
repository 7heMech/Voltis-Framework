import type { RuleResult, ValidationRule } from "@voltis/modules/Validation/Contracts/ValidationRule";

/**
 * Stub rule for phone-number validation. Real implementation is
 * deferred — the format space is large (E.164, country-specific
 * variants, mobile vs landline distinctions) and warrants a focused
 * pass with an established library or a curated rule set.
 *
 * The stub returns a failure string per the `ValidationRule` contract
 * (rules never throw on validation failure) — wiring `v.phone()` into
 * a schema today produces a clean field error rather than crashing
 * the validation pipeline under an unhandled rejection.
 */
export class PhoneRule implements ValidationRule<string>
{
    public readonly name: string = "phone";

    public configure(_parameters: Record<string, unknown>): void
    {
    }

    public validate(): RuleResult
    {
        return "Phone-number validation is not yet available.";
    }
}
