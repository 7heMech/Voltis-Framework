import type { ValidationContext } from "#voltis/modules/Validation/Contracts/ValidationContext";

/**
 * The synchronous part of a rule's outcome — `true` means pass, a string
 * is the failure message (which may contain `:placeholder` tokens that
 * the runner substitutes before pushing into the ErrorBag).
 */
export type RuleResult = true | string;

/**
 * The full outcome shape — sync rules return `RuleResult` directly; async
 * rules (DNS lookups, database checks, etc.) return a Promise. The runner
 * always awaits via `await Promise.resolve(...)` so both forms compose.
 */
export type RuleOutcome = RuleResult | Promise<RuleResult>;

/**
 * Contract for a single validation rule.
 *
 * A rule inspects one value (already type-checked by the field) and
 * either passes or returns a failure message. Rules never throw on
 * validation failure; they return strings.
 *
 * - `name` is the lookup key for `<fieldPath>.<ruleName>` custom-message
 *   overrides on the `RequestValidation.messages()` map.
 * - `placeholders()` exposes a `Record<string, unknown>` of token values
 *   (`:min`, `:max`, etc.) used to render the failure message.
 * - `configure(parameters)` is called by the framework when a rule is
 *   resolved by name from the `RuleRegistry` — it lets the rule receive
 *   the per-call parameters supplied at the chain site
 *   (`v.string().rule('postcode', { country: 'GB' })`).
 */
export interface ValidationRule<Input>
{
    readonly name: string;
    placeholders?(): Record<string, unknown>;
    configure?(parameters: Record<string, unknown>): void;
    validate(value: Input, context: ValidationContext): RuleOutcome;
}
