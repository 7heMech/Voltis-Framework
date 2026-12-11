import {
    assignRouteToBucket,
    createMutableCompiledRouteBucket,
    finaliseCompiledRouteBucket,
    type CompiledRouteBucket,
} from "#voltis/modules/Http/Routing/Internal/CompiledRouteBucket";
import {
    emptyRouteCaptureSpans,
    type CompiledRouteMatch,
} from "#voltis/modules/Http/Routing/Internal/CompiledRouteMatch";
import type { CompiledRouteRecord } from "#voltis/modules/Http/Routing/Internal/CompiledRouteRecord";

export class StaticRouteTable
{
    private readonly bucketsByPath: ReadonlyMap<string, CompiledRouteBucket>;
    private readonly compiledRouteCount: number;

    private constructor(bucketsByPath: Map<string, CompiledRouteBucket>, compiledRouteCount: number)
    {
        this.bucketsByPath = bucketsByPath;
        this.compiledRouteCount = compiledRouteCount;
    }

    public static compile(records: readonly CompiledRouteRecord[]): StaticRouteTable
    {
        const mutableBucketsByPath = new Map<string, ReturnType<typeof createMutableCompiledRouteBucket>>();

        for (const record of records)
        {
            let mutableCompiledRouteBucket = mutableBucketsByPath.get(record.compiledPath);

            if (mutableCompiledRouteBucket === undefined)
            {
                mutableCompiledRouteBucket = createMutableCompiledRouteBucket(record.compiledPath);
                mutableBucketsByPath.set(record.compiledPath, mutableCompiledRouteBucket);
            }

            assignRouteToBucket(mutableCompiledRouteBucket, record);
        }

        const compiledBucketsByPath = new Map<string, CompiledRouteBucket>();

        for (const [path, mutableCompiledRouteBucket] of mutableBucketsByPath)
        {
            compiledBucketsByPath.set(path, finaliseCompiledRouteBucket(mutableCompiledRouteBucket));
        }

        return new StaticRouteTable(compiledBucketsByPath, records.length);
    }

    public count(): number
    {
        return this.compiledRouteCount;
    }

    public findMatch(path: string): CompiledRouteMatch | null
    {
        const compiledRouteBucket = this.bucketsByPath.get(path);

        if (compiledRouteBucket === undefined)
        {
            return null;
        }

        return {
            bucket: compiledRouteBucket,
            path: path,
            captures: emptyRouteCaptureSpans,
            capturedValues: null,
            materialisedParameters: null,
        };
    }
}
