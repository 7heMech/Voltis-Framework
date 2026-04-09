import type { CompiledRouteBucket } from "@voltis/modules/Http/Routing/Internal/CompiledRouteBucket";
import type { CompiledRouteRecord } from "@voltis/modules/Http/Routing/Internal/CompiledRouteRecord";
import type { RouteParamValues } from "@voltis/modules/Http/Routing/Types/RoutePathParams";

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

        routeParameters[routeParameterName] = capturedValues[captureIndex] ?? "";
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

        routeParameters[routeParameterName] = match.path.slice(routeCapture.valueStart, routeCapture.valueEnd);
    }

    return Object.freeze(routeParameters) as RouteParamValues;
}
