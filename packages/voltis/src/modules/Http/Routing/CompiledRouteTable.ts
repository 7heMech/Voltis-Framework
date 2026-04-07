import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import type { RouteDefinition } from "@voltis/modules/Http/Routing/Types/RouteDefinition";

type RouteSlot = "get" | "head" | "post" | "put" | "patch" | "delete" | "options";

type MutableCompiledRouteBucket = {
    path: string;
    methodMask: number;
    get: RouteDefinition | null;
    head: RouteDefinition | null;
    post: RouteDefinition | null;
    put: RouteDefinition | null;
    patch: RouteDefinition | null;
    delete: RouteDefinition | null;
    options: RouteDefinition | null;
};

export type CompiledRouteBucket = Readonly<MutableCompiledRouteBucket> & {
    allowHeader: string;
};

const orderedRouteMethods = [
    HttpMethod.GET,
    HttpMethod.HEAD,
    HttpMethod.POST,
    HttpMethod.PUT,
    HttpMethod.PATCH,
    HttpMethod.DELETE,
    HttpMethod.OPTIONS,
] as const;

export class CompiledRouteTable
{
    private readonly bucketsByPath: ReadonlyMap<string, CompiledRouteBucket>;
    private readonly compiledRouteCount: number;

    private constructor(bucketsByPath: Map<string, CompiledRouteBucket>, compiledRouteCount: number)
    {
        this.bucketsByPath = bucketsByPath;
        this.compiledRouteCount = compiledRouteCount;
    }

    public static compile(routeDefinitions: readonly RouteDefinition[]): CompiledRouteTable
    {
        const mutableBucketsByPath = new Map<string, MutableCompiledRouteBucket>();

        for (const routeDefinition of routeDefinitions)
        {
            let mutableCompiledRouteBucket = mutableBucketsByPath.get(routeDefinition.path);

            if (mutableCompiledRouteBucket === undefined)
            {
                mutableCompiledRouteBucket = createMutableCompiledRouteBucket(routeDefinition.path);
                mutableBucketsByPath.set(routeDefinition.path, mutableCompiledRouteBucket);
            }

            assignRouteToBucket(mutableCompiledRouteBucket, routeDefinition);
        }

        const compiledBucketsByPath = new Map<string, CompiledRouteBucket>();

        for (const [path, mutableCompiledRouteBucket] of mutableBucketsByPath)
        {
            const compiledRouteBucket: CompiledRouteBucket = Object.freeze({
                path: path,
                methodMask: mutableCompiledRouteBucket.methodMask,
                allowHeader: buildAllowHeader(mutableCompiledRouteBucket.methodMask),
                get: mutableCompiledRouteBucket.get,
                head: mutableCompiledRouteBucket.head,
                post: mutableCompiledRouteBucket.post,
                put: mutableCompiledRouteBucket.put,
                patch: mutableCompiledRouteBucket.patch,
                delete: mutableCompiledRouteBucket.delete,
                options: mutableCompiledRouteBucket.options,
            });

            compiledBucketsByPath.set(path, compiledRouteBucket);
        }

        return new CompiledRouteTable(compiledBucketsByPath, routeDefinitions.length);
    }

    public count(): number
    {
        return this.compiledRouteCount;
    }

    public findBucket(path: string): CompiledRouteBucket | undefined
    {
        return this.bucketsByPath.get(path);
    }

    public findRoute(bucket: CompiledRouteBucket, method: HttpMethod): RouteDefinition | null
    {
        if (method === HttpMethod.HEAD)
        {
            return bucket.head ?? bucket.get;
        }

        const routeSlot = resolveRouteSlot(method);

        if (routeSlot === null)
        {
            return null;
        }

        return bucket[routeSlot];
    }
}

function createMutableCompiledRouteBucket(path: string): MutableCompiledRouteBucket
{
    return {
        path: path,
        methodMask: 0,
        get: null,
        head: null,
        post: null,
        put: null,
        patch: null,
        delete: null,
        options: null,
    };
}

function assignRouteToBucket(bucket: MutableCompiledRouteBucket, routeDefinition: RouteDefinition): void
{
    const routeSlot = resolveRouteSlot(routeDefinition.method);

    if (routeSlot === null)
    {
        throw new Error(`Unsupported route method: ${routeDefinition.method}`);
    }

    if (bucket[routeSlot] !== null)
    {
        throw new Error(`Duplicate route registration detected for ${routeDefinition.method} ${routeDefinition.path}.`);
    }

    bucket[routeSlot] = routeDefinition;
    bucket.methodMask |= resolveRouteMethodMask(routeDefinition.method);

    if (routeDefinition.method === HttpMethod.GET)
    {
        // HEAD is implicitly supported whenever GET is registered.
        bucket.methodMask |= resolveRouteMethodMask(HttpMethod.HEAD);
    }
}

function resolveRouteSlot(method: HttpMethod): RouteSlot | null
{
    switch (method)
    {
        case HttpMethod.GET:
            return "get";
        case HttpMethod.HEAD:
            return "head";
        case HttpMethod.POST:
            return "post";
        case HttpMethod.PUT:
            return "put";
        case HttpMethod.PATCH:
            return "patch";
        case HttpMethod.DELETE:
            return "delete";
        case HttpMethod.OPTIONS:
            return "options";
        default:
            return null;
    }
}

function resolveRouteMethodMask(method: HttpMethod): number
{
    switch (method)
    {
        case HttpMethod.GET:
            return 1 << 0;
        case HttpMethod.HEAD:
            return 1 << 1;
        case HttpMethod.POST:
            return 1 << 2;
        case HttpMethod.PUT:
            return 1 << 3;
        case HttpMethod.PATCH:
            return 1 << 4;
        case HttpMethod.DELETE:
            return 1 << 5;
        case HttpMethod.OPTIONS:
            return 1 << 6;
        default:
            return 0;
    }
}

function buildAllowHeader(methodMask: number): string
{
    const allowedMethods: string[] = [];

    for (const orderedRouteMethod of orderedRouteMethods)
    {
        const orderedRouteMethodMask = resolveRouteMethodMask(orderedRouteMethod);

        // Bitwise AND to check if the method mask is set for the ordered route method
        if ((methodMask & orderedRouteMethodMask) !== 0)
        {
            allowedMethods.push(orderedRouteMethod);
        }
    }

    return allowedMethods.join(", ");
}
