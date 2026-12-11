import type { MiddlewareIdentity } from "#voltis/modules/Http/Middleware/Types/MiddlewareReference";
import type { MiddlewareGroupKey } from "#voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";
import type { MiddlewareAliasKey } from "#voltis/modules/Http/Middleware/Types/MiddlewareAliasKey";
import { UnresolvedMiddlewareKeyLocation } from "#voltis/modules/Http/Routing/Enums/UnresolvedMiddlewareKeyLocation";
import { UnresolvedMiddlewareKeyError } from "#voltis/modules/Http/Routing/Errors/UnresolvedMiddlewareKeyError";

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
        throw new UnresolvedMiddlewareKeyError(value, UnresolvedMiddlewareKeyLocation.EXCLUDED_LIST);
    }

    return value as MiddlewareIdentity;
}
