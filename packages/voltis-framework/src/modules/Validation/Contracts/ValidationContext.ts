/**
 * The context passed to every rule during validation.
 *
 * Carries the current field's dot-notation path, the original root data being
 * validated (used by cross-field rules in Phase 2), and any caller-supplied
 * custom messages keyed by `<fieldPath>.<ruleName>`.
 */
export interface ValidationContext
{
    readonly fieldPath: string;
    readonly rootData: unknown;
    readonly customMessages: Readonly<Record<string, string>>;
}
