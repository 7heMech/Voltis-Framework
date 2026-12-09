/**
 * Validation module configuration.
 *
 * Controls runtime behaviour of the framework's validation pipeline that
 * is global rather than schema-local — i.e. limits that should apply to
 * every `v.array(...)`, `v.schema(...)`, etc. regardless of what the
 * author wrote in any particular RequestValidation class.
 *
 * Schema-local rules like `.min(n)`, `.max(n)`, `.email()` are configured
 * where the schema is declared, not here. This file is for the framework-
 * level settings that you'd otherwise have to repeat on every field.
 */
export const validationConfig = {
    /**
     * Hard upper bound on the number of items the framework will iterate
     * when validating an `ArrayField` (`v.array(...)`). Enforced before
     * per-item validation begins, so an oversized input is rejected with a
     * single error instead of allocating per-item `ValidationContext`
     * objects and awaiting the inner validator for every entry.
     *
     * This exists as a resource-safety guard against payloads that would
     * otherwise exhaust heap or saturate the event loop before the HTTP
     * layer could respond — a practical DoS vector on any public endpoint
     * that accepts an optional array field with no explicit `.max(...)`.
     *
     * Distinct from the chainable `.max(n)` rule: `.max(n)` is a per-
     * schema author choice that produces a normal validation error;
     * `maxArrayItems` is the framework safety net for array fields
     * that don't declare their own upper bound. Set this to the
     * largest array size your unbounded `v.array(...)` fields should
     * ever accept.
     *
     * A per-route `.max(n)`, `.between(_, n)`, or `.size(n)` higher
     * than this value lifts the cap for that specific field — the
     * route author has explicitly declared the upper bound, so the
     * safety net steps aside. Lower values do not lower the cap; the
     * schema rule fails the request inside the safety-net window with
     * its own message. No global config change is required for a
     * single endpoint that needs to accept more items.
     */
    maxArrayItems: 1_000,

    /**
     * The most characters (Unicode code points) a string field,
     * `v.string()` or `v.password()`, accepts. Checked after the type
     * check and before any rule, so an oversized value is refused with
     * one error before a pattern, a database rule or a hash reads it.
     *
     * A field's own `.max(n)` or `.size(n)` higher than this value
     * raises it for that field, and a field built with
     * `v.string({ maxBytes })` is held to that many UTF-8 bytes in its
     * place. Optional: left out, the framework uses 65,536.
     */
    maxStringLength: 65_536,
};
