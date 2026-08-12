import type { MiddlewareIdentity } from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";
import type { MiddlewareGroupKey } from "@voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";
import type { MiddlewareAliasKey } from "@voltis/modules/Http/Middleware/Types/MiddlewareAliasKey";

/**
 * Post-compile cast for the excluded list: asserts that every entry is a
 * resolved `MiddlewareIdentity`. Parallel guard to
 * `asResolvedMiddlewareReference` so a group or alias key leaking into
 * `excluded` is caught with a clear error rather than silently failing to
 * match the middleware it was meant to exclude.
 */
export function asResolvedMiddlewareIdentity(
    value: MiddlewareIdentity | MiddlewareGroupKey | MiddlewareAliasKey
): MiddlewareIdentity
{
    if (typeof value === "string")
    {
        throw new Error(
            `Unresolved middleware key "${value}" encountered in excluded middleware list. ` +
            `Router.compile() must be called before dispatching routes.`
        );
    }

    return value as MiddlewareIdentity;
}
