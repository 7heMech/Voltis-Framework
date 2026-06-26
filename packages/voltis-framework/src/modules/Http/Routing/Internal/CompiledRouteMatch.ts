import type { CompiledRouteBucket } from "@voltis/modules/Http/Routing/Internal/CompiledRouteBucket";
import type { CompiledRouteRecord } from "@voltis/modules/Http/Routing/Internal/CompiledRouteRecord";
import type { RouteParamValues } from "@voltis/modules/Http/Routing/Types/RoutePathParams";
import { MalformedRouteParameterException } from "@voltis/modules/Http/Exceptions/MalformedRouteParameterException";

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

    for (let captureIndex = 0; captureIndex < record.parameterNames.length; captureIndex++)
    {
        const routeParameterName = record.parameterNames[captureIndex];

        routeParameters[routeParameterName] = decodeRouteParameterValue(
            routeParameterName,
            capturedValues[captureIndex] ?? ""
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

    for (let captureIndex = 0; captureIndex < record.parameterNames.length; captureIndex++)
    {
        const routeParameterName = record.parameterNames[captureIndex];
        const routeCapture = match.captures[captureIndex];

        routeParameters[routeParameterName] = decodeRouteParameterValue(
            routeParameterName,
            match.path.slice(routeCapture.valueStart, routeCapture.valueEnd)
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
 * The constraint (regex) check runs earlier, in the matcher, against the RAW
 * encoded segment; decoding here is purely about exposure and never re-validates.
 *
 * A malformed escape (or invalid-UTF-8 byte sequence) makes `decodeURIComponent`
 * throw — this is malformed client input, so it is surfaced loud as a 400 via
 * {@link MalformedRouteParameterException} rather than crashing as an uncaught
 * `URIError` (500) or being silently repaired. The `includes("%")` fast path
 * skips both the work and the throw site for the common no-escape value.
 */
function decodeRouteParameterValue(parameterName: string, rawValue: string): string
{
    if (rawValue.includes("%") === false)
    {
        return rawValue;
    }

    try
    {
        return decodeURIComponent(rawValue);
    }
    catch (error)
    {
        throw new MalformedRouteParameterException(parameterName, { cause: error });
    }
}
