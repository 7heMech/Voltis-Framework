import {
    assignRouteToBucket,
    createMutableCompiledRouteBucket,
    finaliseCompiledRouteBucket,
    type CompiledRouteBucket,
    type MutableCompiledRouteBucket,
} from "@voltis/modules/Http/Routing/Internal/CompiledRouteBucket";
import {
    emptyRouteCaptureSpans,
    emptyRouteParameters,
    type CompiledRouteMatch,
} from "@voltis/modules/Http/Routing/Internal/CompiledRouteMatch";
import type { CompiledRouteRecord } from "@voltis/modules/Http/Routing/Internal/CompiledRouteRecord";
import type { RouteParamValues } from "@voltis/modules/Http/Routing/Types/RoutePathParams";

export type RegexRouteMatcherInput = {
    readonly signature: string;
    readonly regularExpression: RegExp;
    readonly record: CompiledRouteRecord;
};

type RegexRouteEntry = {
    readonly regularExpression: RegExp;
    readonly bucket: CompiledRouteBucket;
    readonly parameterNames: readonly string[];
    readonly priorityVector: readonly number[];
};

export class RegexRouteMatcher
{
    private readonly entries: readonly RegexRouteEntry[];
    private readonly compiledRouteCount: number;

    private constructor(entries: readonly RegexRouteEntry[], compiledRouteCount: number)
    {
        this.entries = entries;
        this.compiledRouteCount = compiledRouteCount;
    }

    public static compile(inputs: readonly RegexRouteMatcherInput[]): RegexRouteMatcher
    {
        const groupedRegexRouteEntries = new Map<string, {
            regularExpression: RegExp;
            bucket: MutableCompiledRouteBucket;
            parameterNames: readonly string[];
            priorityVector: readonly number[];
        }>();

        for (const input of inputs)
        {
            let groupedRegexRouteEntry = groupedRegexRouteEntries.get(input.signature);

            if (groupedRegexRouteEntry === undefined)
            {
                groupedRegexRouteEntry = {
                    regularExpression: input.regularExpression,
                    bucket: createMutableCompiledRouteBucket(input.record.compiledPath),
                    parameterNames: input.record.parameterNames,
                    priorityVector: input.record.priorityVector,
                };

                groupedRegexRouteEntries.set(input.signature, groupedRegexRouteEntry);
            }

            assignRouteToBucket(groupedRegexRouteEntry.bucket, input.record);
        }

        const entries = [...groupedRegexRouteEntries.values()].map((groupedRegexRouteEntry) => {
            return Object.freeze({
                regularExpression: groupedRegexRouteEntry.regularExpression,
                bucket: finaliseCompiledRouteBucket(groupedRegexRouteEntry.bucket),
                parameterNames: groupedRegexRouteEntry.parameterNames,
                priorityVector: groupedRegexRouteEntry.priorityVector,
            });
        }).sort((left, right) => {
            return RegexRouteMatcher.comparePriorityVectors(left.priorityVector, right.priorityVector);
        });

        return new RegexRouteMatcher(entries, inputs.length);
    }

    public count(): number
    {
        return this.compiledRouteCount;
    }

    public findMatch(path: string): CompiledRouteMatch | null
    {
        for (const entry of this.entries)
        {
            const regularExpressionMatch = entry.regularExpression.exec(path);

            if (regularExpressionMatch === null)
            {
                continue;
            }

            if (entry.parameterNames.length === 0)
            {
                return {
                    bucket: entry.bucket,
                    path: path,
                    captures: emptyRouteCaptureSpans,
                    materialisedParameters: emptyRouteParameters,
                };
            }

            const routeParameters: Record<string, string> = {};

            for (let parameterIndex = 0; parameterIndex < entry.parameterNames.length; parameterIndex++)
            {
                const parameterName = entry.parameterNames[parameterIndex];

                routeParameters[parameterName] = regularExpressionMatch[parameterIndex + 1] ?? "";
            }

            return {
                bucket: entry.bucket,
                path: path,
                captures: emptyRouteCaptureSpans,
                materialisedParameters: Object.freeze(routeParameters) as RouteParamValues,
            };
        }

        return null;
    }

    private static comparePriorityVectors(left: readonly number[], right: readonly number[]): number
    {
        const longestLength = Math.max(left.length, right.length);

        for (let index = 0; index < longestLength; index++)
        {
            const leftValue = left[index] ?? -1;
            const rightValue = right[index] ?? -1;

            if (leftValue !== rightValue)
            {
                return rightValue - leftValue;
            }
        }

        return 0;
    }
}
