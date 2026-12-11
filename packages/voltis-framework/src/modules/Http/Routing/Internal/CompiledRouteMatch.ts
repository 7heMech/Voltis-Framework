import type { CompiledRouteBucket } from "#voltis/modules/Http/Routing/Internal/CompiledRouteBucket";
import type { CompiledRouteRecord } from "#voltis/modules/Http/Routing/Internal/CompiledRouteRecord";
import type { RouteParamValues } from "#voltis/modules/Http/Routing/Types/RoutePathParams";
import { MalformedRouteParameterException } from "#voltis/modules/Http/Exceptions/MalformedRouteParameterException";
import { UnsafeRouteParameterException } from "#voltis/modules/Http/Exceptions/UnsafeRouteParameterException";

// An encoded path separator — `%2F` (`/`) or `%5C` (`\`), either hex case. These
// survive URL normalisation (unlike a literal `..`/`/`) and would decode into a
// structural separator, the path-traversal vector — so they are rejected by
// default unless the route opts in via `.allowEncodedSlashes()`.
const ENCODED_PATH_SEPARATOR = /%2[fF]|%5[cC]/;

// C0 controls, DEL, and C1 controls — NUL poisoning, log/response-splitting
// newlines, terminal escapes. Never legitimate in a path segment; rejected
// unconditionally (no opt-in), checked on the DECODED value.
const CONTROL_CHARACTER = /[\u0000-\u001F\u007F-\u009F]/;

export type RouteCaptureSpan = {
    readonly valueStart: number;
    readonly valueEnd: number;
};

export type CompiledRouteMatch = {
    readonly bucket: CompiledRouteBucket;
    readonly path: string;
    readonly captures: readonly RouteCaptureSpan[];
    readonly capturedValues: readonly string[] | null;
    readonly materialisedParameters: RouteParamValues | null;
};

export const emptyRouteCaptureSpans = Object.freeze([]) as readonly RouteCaptureSpan[];
export const emptyRouteParameters = Object.freeze({}) as RouteParamValues;

export function materialiseMatchedRouteParameters(
    match: CompiledRouteMatch,
    record: CompiledRouteRecord
): RouteParamValues
{
    if (match.materialisedParameters !== null)
    {
        return match.materialisedParameters;
    }

    if (record.parameterNames.length === 0)
    {
        return emptyRouteParameters;
    }

    // Regex fallback precomputes raw capture values, but parameter names must still
    // come from the final method-specific record selected from the shared route bucket.
    if (match.capturedValues !== null)
    {
        return materialiseCapturedRouteValues(record, match.capturedValues);
    }

    // Trie-based matching stores capture spans so values can be sliced lazily from the path.
    return materialiseCapturedRouteSpans(match, record);
}

function materialiseCapturedRouteValues(
    record: CompiledRouteRecord,
    capturedValues: readonly string[]
): RouteParamValues
{
    if (record.parameterNames.length !== capturedValues.length)
    {
        throw new Error(`Route parameter capture mismatch for ${record.definition.path}.`);
    }

    const routeParameters: Record<string, string> = {};
    const allowEncodedSlashes = record.definition.metadata.allowEncodedSlashes;

    for (let captureIndex = 0; captureIndex < record.parameterNames.length; captureIndex++)
    {
        const routeParameterName = record.parameterNames[captureIndex];

        routeParameters[routeParameterName] = decodeRouteParameterValue(
            routeParameterName,
            capturedValues[captureIndex] ?? "",
            allowEncodedSlashes
        );
    }

    return Object.freeze(routeParameters) as RouteParamValues;
}

function materialiseCapturedRouteSpans(
    match: CompiledRouteMatch,
    record: CompiledRouteRecord
): RouteParamValues
{
    if (record.parameterNames.length !== match.captures.length)
    {
        throw new Error(`Route parameter capture mismatch for ${record.definition.path}.`);
    }

    const routeParameters: Record<string, string> = {};
    const allowEncodedSlashes = record.definition.metadata.allowEncodedSlashes;

    for (let captureIndex = 0; captureIndex < record.parameterNames.length; captureIndex++)
    {
        const routeParameterName = record.parameterNames[captureIndex];
        const routeCapture = match.captures[captureIndex];

        routeParameters[routeParameterName] = decodeRouteParameterValue(
            routeParameterName,
            match.path.slice(routeCapture.valueStart, routeCapture.valueEnd),
            allowEncodedSlashes
        );
    }

    return Object.freeze(routeParameters) as RouteParamValues;
}

/**
 * Turn a raw captured path segment into the decoded value exposed on
 * `request.params`, so handlers see the logical value (`"José"`) rather than the
 * percent-encoded wire form (`"Jos%C3%A9"`). A literal `/` inside a greedy `**`
 * capture is left intact — `decodeURIComponent` only collapses `%XX` escapes.
 *
 * The route's constraint (regex) check runs earlier, in the matcher, against the
 * RAW encoded segment; decoding here is purely about exposure and never
 * re-validates. Three security boundaries are enforced before a value is handed
 * to a handler:
 *
 *   - A malformed escape (or invalid-UTF-8 sequence) makes `decodeURIComponent`
 *     throw — surfaced loud as a 400 ({@link MalformedRouteParameterException}),
 *     never an uncaught `URIError` (500) or a silently-repaired `U+FFFD`.
 *   - An encoded path separator (`%2F` / `%5C`) is rejected by default
 *     ({@link UnsafeRouteParameterException}) — a decoded slash is the
 *     path-traversal vector — unless the route opted in via
 *     `.allowEncodedSlashes()` (the `allowEncodedSlashes` flag).
 *   - A decoded control character (C0 / DEL / C1) is rejected unconditionally —
 *     NUL poisoning, log/response-splitting newlines, terminal escapes are never
 *     legitimate in a path segment, so there is no opt-in.
 *
 * The `includes("%")` fast path skips the work, the escape inspection, and the
 * throw sites entirely for the common value that carries nothing encoded.
 */
function decodeRouteParameterValue(parameterName: string, rawValue: string, allowEncodedSlashes: boolean): string
{
    if (rawValue.includes("%") === false)
    {
        return rawValue;
    }

    if (allowEncodedSlashes === false && ENCODED_PATH_SEPARATOR.test(rawValue) === true)
    {
        throw new UnsafeRouteParameterException(parameterName, "an encoded path separator (%2F or %5C)");
    }

    let decodedValue: string;

    try
    {
        decodedValue = decodeURIComponent(rawValue);
    }
    catch (error)
    {
        throw new MalformedRouteParameterException(parameterName, { cause: error });
    }

    if (CONTROL_CHARACTER.test(decodedValue) === true)
    {
        throw new UnsafeRouteParameterException(parameterName, "a control character");
    }

    return decodedValue;
}
