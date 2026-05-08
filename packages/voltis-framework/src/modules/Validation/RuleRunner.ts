import type { ErrorBag } from "@voltis/modules/Validation/ErrorBag";
import type { ValidationContext } from "@voltis/modules/Validation/Contracts/ValidationContext";
import type { ValidationRule } from "@voltis/modules/Validation/Contracts/ValidationRule";

export type RuleRunnerOptions = {
    /**
     * When `true` (the default in Phase 1), the runner stops at the first
     * failed rule for a given field rather than collecting every rule's
     * failure. Phase 2 will let the userland config (`validation.stopOnFirstFailure`)
     * drive this.
     */
    readonly stopOnFirstFailure?: boolean;
};

/**
 * Iterates a list of rules over a single value and writes failures into the
 * provided ErrorBag using the field path from the context.
 *
 * The runner is deliberately small: it does no type-checking, no defaulting,
 * and no presence handling — those are the FieldValidator's responsibility.
 * It only sees a value the field has already vetted as the right type.
 */
export class RuleRunner
{
    private readonly stopOnFirstFailure: boolean;

    public constructor(options: RuleRunnerOptions = {})
    {
        this.stopOnFirstFailure = options.stopOnFirstFailure ?? true;
    }

    public run<Input>(
        rules: readonly ValidationRule<Input>[],
        value: Input,
        context: ValidationContext,
        errors: ErrorBag
    ): void
    {
        for (const rule of rules)
        {
            const result = rule.validate(value, context);

            if (result === true)
            {
                continue;
            }

            const overrideKey = `${context.fieldPath}.${rule.name}`;
            const message = context.customMessages[overrideKey] ?? result;
            errors.add(context.fieldPath, message);

            if (this.stopOnFirstFailure)
            {
                return;
            }
        }
    }
}
