import type { ValidationRun } from "#voltis/modules/Validation/ValidationRun";

/**
 * The context passed to every rule and to the field validator's
 * runValidation. Carries:
 *
 * - `fieldPath` — current field's dot-notation path (e.g. `address.line1`,
 *   or `tags.0.name` when validating an array item).
 * - `rootData` — the original root data being validated. Used by
 *   reference-resolving rules (`v.ref(...)`) and by refinements.
 * - `attributeName` — the human-readable display name for this field,
 *   substituted into `:attribute` placeholders. Resolved from
 *   `RequestValidation.attributes()` or a humanised fallback.
 * - `attributeOverrides` — the full attributes map, threaded through so
 *   nested calls (array items, conditional fields) can re-resolve their
 *   own attribute name.
 * - `customMessages` — caller-supplied `<fieldPath>.<ruleName>` overrides
 *   from `RequestValidation.messages()`. Wildcard keys (`tags.*.name.required`)
 *   are matched by the runner.
 * - `validationRun` — the state that lasts this one run (the database
 *   checks already started, shared by identical checks). Created once
 *   per run by `SchemaValidator.runWithMessages`; a context built for a
 *   nested schema or an array item spreads its parent so it carries the
 *   same run.
 */
export interface ValidationContext
{
    readonly fieldPath: string;
    readonly rootData: unknown;
    readonly attributeName: string;
    readonly attributeOverrides: Readonly<Record<string, string>>;
    readonly customMessages: Readonly<Record<string, string>>;
    readonly validationRun: ValidationRun;
}
