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

        cursor = (cursor as Record<string, unknown>)[segment];
    }

    return cursor;
}
