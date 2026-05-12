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
 */
export interface ValidationContext
{
    readonly fieldPath: string;
    readonly rootData: unknown;
    readonly attributeName: string;
    readonly attributeOverrides: Readonly<Record<string, string>>;
    readonly customMessages: Readonly<Record<string, string>>;
}
