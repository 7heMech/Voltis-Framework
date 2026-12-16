import type { ErrorBag } from "#voltis/modules/Validation/ErrorBag";
import type { ValidationContext } from "#voltis/modules/Validation/Contracts/ValidationContext";
import type { ValidationRule } from "#voltis/modules/Validation/Contracts/ValidationRule";
import { formatMessage, humaniseAttribute } from "#voltis/modules/Validation/Helpers/messageFormatter";
import { findCustomMessage } from "#voltis/modules/Validation/Helpers/wildcardMatcher";

/**
 * One rule plus the chain-time decoration that goes with it: an optional
 * per-rule `.message(text)` override and the positional bail flag set
 * by `.bail()` on the parent field.
 *
 * `bailOnFailure: true` means "if this rule fails, stop processing more
 * rules for this field". Whether that flag is set depends on whether
 * `.bail()` was called BEFORE this rule was pushed onto the chain.
 */
export type RuleEntry<Input> = {
    readonly rule: ValidationRule<Input>;
    customMessage: string | null;
    readonly bailOnFailure: boolean;
};

/**
 * Walks a field's `RuleEntry[]` in order, awaiting each rule's outcome
 * (sync rules just resolve immediately), formatting failure messages
 * with placeholder substitution, and writing them into the supplied
 * `ErrorBag`. Honours the per-rule bail flag.
 *
 * The runner does no presence/null/type handling — those happen earlier
 * in `FieldValidator.runValidation`. By the time the runner sees a
 * value, it's already the correct runtime type for the rule.
 */
export class RuleRunner
{
    public async run<Input>(
        entries: readonly RuleEntry<Input>[],
        value: Input,
        context: ValidationContext,
        errors: ErrorBag
    ): Promise<void>
    {
        for (const entry of entries)
        {
            const rawResult = entry.rule.validate(value, context);
            const result = await Promise.resolve(rawResult);

            if (result === true)
            {
                continue;
            }

            const template = this.resolveTemplate(entry, context, result);
            const placeholders = this.collectPlaceholders(entry.rule, context.attributeName);
            const formatted = formatMessage(template, placeholders);

            errors.add(context.fieldPath, formatted);

            if (entry.bailOnFailure)
            {
                return;
            }
        }
    }

    /**
     * Resolution order:
     *   1. `<fieldPath>.<ruleName>` override on `context.customMessages`
     *      (from `RequestValidation.messages()`), with wildcard support.
     *   2. The chain-level override set by `.message(text)` on the entry.
     *   3. The default English string returned by the rule.
     */
    private resolveTemplate(entry: RuleEntry<unknown>, context: ValidationContext, defaultMessage: string): string
    {
        const overrideKey = `${context.fieldPath}.${entry.rule.name}`;
        const fromUserland = findCustomMessage(overrideKey, context.customMessages);

        if (fromUserland !== undefined)
        {
            return fromUserland;
        }

        if (entry.customMessage !== null)
        {
            return entry.customMessage;
        }

        return defaultMessage;
    }

    private collectPlaceholders(rule: ValidationRule<unknown>, attributeName: string): Record<string, unknown>
    {
        const ownPlaceholders = rule.placeholders?.() ?? {};
        return { attribute: attributeName, ...ownPlaceholders };
    }
}

/**
 * Resolve the human-readable attribute name for a field path. Userland
 * supplies overrides via `RequestValidation.attributes()`; absent an
 * override, the field path is humanised
 * (`accountType.companyName` → `account type company name`).
 */
export function resolveAttributeName(
    fieldPath: string,
    attributeOverrides: Readonly<Record<string, string>>
): string
{
    if (fieldPath in attributeOverrides)
    {
        return attributeOverrides[fieldPath]!;
    }

    return humaniseAttribute(fieldPath);
}
