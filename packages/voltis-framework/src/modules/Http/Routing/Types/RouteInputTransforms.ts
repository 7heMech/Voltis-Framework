import type { InputTransformReference } from "@voltis/modules/Http/Inputs/Transforms/InputTransform";

/**
 * The per-route input-transform metadata holder. Mirrors the `excluded`
 * half of `RouteMiddlewareDefinition`, but far simpler: an input transform
 * is always a class reference (never a string group/alias key and never a
 * bound instance), so exclusion needs no compile-time expansion or
 * identity-resolution step — the references are stored directly and matched
 * by reference in `InputTransformStackBuilder`.
 *
 * There is no `before`/`after` because a route does not ADD transforms; the
 * global apply order is fixed by the kernel's `inputTransforms`
 * declaration, and a route may only opt OUT of entries via
 * `.withoutInputTransform(...)`. Constructed and cloned via the `Helpers/`
 * factories so group inheritance never shares one holder between routes.
 */
export type RouteInputTransformsDefinition = {
    readonly excluded: InputTransformReference[];
};
