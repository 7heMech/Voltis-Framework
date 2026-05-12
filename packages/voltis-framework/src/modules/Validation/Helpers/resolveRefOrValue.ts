import type { ValidationContext } from "@voltis/modules/Validation/Contracts/ValidationContext";
import { FieldReference, isFieldReference } from "@voltis/modules/Validation/Refs/FieldReference";

/**
 * Resolve a comparand: if it's a `FieldReference`, walk `context.rootData`
 * by the reference's dot-path and return the value found there. Otherwise
 * return the literal value as-is.
 *
 * Returns `undefined` when the reference points at a missing path. Each
 * comparison rule decides how to handle that case (typically by emitting
 * a "cannot compare to missing reference" message), but the helper itself
 * stays neutral.
 */
export function resolveRefOrValue<TargetType>(
    input: TargetType | FieldReference<TargetType>,
    context: ValidationContext
): TargetType | undefined
{
    if (!isFieldReference(input))
    {
        return input;
    }

    return walkPath(context.rootData, input.path) as TargetType | undefined;
}

/**
 * Describe a comparand for use in error messages. References render as
 * their path (e.g. `password`); literals render via String coercion.
 */
export function describeComparand(input: unknown): string
{
    if (isFieldReference(input))
    {
        return input.path;
    }

    if (input instanceof Date)
    {
        return input.toISOString();
    }

    return String(input);
}

/**
 * Walk a dot-notation path against an arbitrary root object. Returns
 * `undefined` whenever the path traverses a missing or non-object node.
 *
 * Exposed alongside `resolveRefOrValue` because the same path-walking
 * logic is needed by `.when(dependencyPath, ...)` for resolving a
 * field's dependency value, and by refinements for resolving the
 * comparand of a custom predicate.
 *
 * ## Own-properties-only semantic
 *
 * Each segment is gated by `Object.hasOwn(cursor, segment)` so the
 * traversal never crosses the prototype chain. Validation payloads
 * are JSON-shaped — the right semantic for a `v.ref(...)` lookup is
 * "follow keys that the payload actually owns", not "follow any key
 * reachable through `Object.prototype`". Two concrete problems this
 * avoids:
 *
 *  - **`__proto__` segments returning the prototype.** A schema author
 *    writing `v.ref('__proto__')` against a plain object would
 *    otherwise get back `Object.prototype` itself, because the
 *    `__proto__` getter on `Object.prototype` slips past the
 *    `typeof === "object"` guard. With `hasOwn` the segment resolves
 *    to `undefined` like any other missing key.
 *  - **Prototype-polluted keys leaking through.** If anything
 *    upstream of the validator (a buggy deep-merge in a dependency,
 *    a `target[userKey] = value` sink in app code, etc.) had set
 *    `Object.prototype.isAdmin = true`, `v.ref('isAdmin')` would
 *    otherwise resolve to `true` against any payload that didn't
 *    declare `isAdmin` of its own — silently flipping comparison-
 *    rule outcomes. The own-property guard makes the result depend
 *    only on the payload, never on global mutable state.
 *
 * Schema paths come from developer-authored code today (not raw
 * user input), so this is hardening rather than an active exploit
 * fix — but it makes the resolved-comparand value depend only on
 * the validated payload, which is what every consumer of `walkPath`
 * already assumes.
 */
export function walkPath(root: unknown, path: string): unknown
{
    if (path === "")
    {
        return root;
    }

    const segments = path.split(".");
    let cursor: unknown = root;

    for (const segment of segments)
    {
        if (cursor === null || cursor === undefined)
        {
            return undefined;
        }

        if (typeof cursor !== "object")
        {
            return undefined;
        }

        if (!Object.hasOwn(cursor, segment))
        {
            return undefined;
        }

        cursor = (cursor as Record<string, unknown>)[segment];
    }

    return cursor;
}
