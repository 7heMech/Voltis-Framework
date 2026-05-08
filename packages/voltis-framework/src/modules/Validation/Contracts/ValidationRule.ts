import type { ValidationContext } from "@voltis/modules/Validation/Contracts/ValidationContext";

/**
 * The result of running a single rule against a value.
 *
 * `true` means the rule passed. A string is the failure message that will be
 * pushed onto the ErrorBag for this field.
 *
 * Phase 2 will widen this to also accept `Promise<true | string>` so async
 * rules can participate in the same pipeline. The runner is structured so
 * that change is purely additive.
 */
export type RuleResult = true | string;

/**
 * Contract for a single validation rule.
 *
 * A rule is a small, focused unit of work — it inspects one value (already
 * type-checked by the field) and either passes or returns a message. Rules
 * never throw for validation failures; they return strings.
 *
 * `name` is used for custom-message lookups (e.g. the user can override the
 * `min` rule's message via `'name.min': '...'` on a RequestValidation's
 * `messages()` map).
 */
export interface ValidationRule<Input>
{
    readonly name: string;
    validate(value: Input, context: ValidationContext): RuleResult;
}
