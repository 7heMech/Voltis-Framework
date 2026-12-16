import type { FieldReference } from "#voltis/modules/Validation/Refs/FieldReference";

/**
 * A comparand for a datetime-style rule: either a parsed instance of
 * the target type, an ISO 8601 string (re-parsed against the field's
 * parser), or a `FieldReference` to another field's value.
 */
export type DateTimeComparand<ValueType> = ValueType | string | FieldReference<ValueType | string>;
