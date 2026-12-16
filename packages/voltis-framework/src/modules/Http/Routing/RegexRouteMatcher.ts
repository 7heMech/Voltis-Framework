import {
    assignRouteToBucket,
    createMutableCompiledRouteBucket,
    finaliseCompiledRouteBucket,
    type CompiledRouteBucket,
    type MutableCompiledRouteBucket,
} from "#voltis/modules/Http/Routing/Internal/CompiledRouteBucket";
import {
    emptyRouteCaptureSpans,
    emptyRouteParameters,
    type CompiledRouteMatch,
} from "#voltis/modules/Http/Routing/Internal/CompiledRouteMatch";
import type { CompiledRouteRecord } from "#voltis/modules/Http/Routing/Internal/CompiledRouteRecord";

export type RegexRouteMatcherInput = {
    readonly signature: string;
    readonly regularExpression: RegExp;
    readonly record: CompiledRouteRecord;
};

type RegexRouteEntry = {
    readonly regularExpression: RegExp;
    readonly bucket: CompiledRouteBucket;
    readonly parameterCount: number;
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
            parameterCount: number;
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
                    parameterCount: input.record.parameterNames.length,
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
                parameterCount: groupedRegexRouteEntry.parameterCount,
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

            if (entry.parameterCount === 0)
            {
                return {
                    bucket: entry.bucket,
                    path: path,
                    captures: emptyRouteCaptureSpans,
                    capturedValues: null,
                    materialisedParameters: emptyRouteParameters,
                };
            }

            return {
                bucket: entry.bucket,
                path: path,
                captures: emptyRouteCaptureSpans,
                // Parameter names may differ across methods that share the same fallback bucket,
                // so values are deferred until the final method-specific record is resolved.
                capturedValues: Object.freeze(
                    regularExpressionMatch
                        .slice(1, entry.parameterCount + 1)
                        .map((capturedValue) => capturedValue ?? "")
                ) as readonly string[],
                materialisedParameters: null,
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
