import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import type { CompiledRouteRecord } from "@voltis/modules/Http/Routing/Internal/CompiledRouteRecord";

export type RouteSlot = "get" | "head" | "post" | "put" | "patch" | "delete" | "options";

export type MutableCompiledRouteBucket = {
    path: string;
    methodMask: number;
    get: CompiledRouteRecord | null;
    head: CompiledRouteRecord | null;
    post: CompiledRouteRecord | null;
    put: CompiledRouteRecord | null;
    patch: CompiledRouteRecord | null;
    delete: CompiledRouteRecord | null;
    options: CompiledRouteRecord | null;
};

/**
 * A compiled route bucket groups all HTTP method route records for a single path.
 *
 * It extends the mutable bucket structure with a precomputed Allow header string.
 * The Allow header is stored here at the bucket level rather than on individual
 * route records because it represents all methods available for the path, not
 * just the method of one registered route.
 */
export type CompiledRouteBucket = Readonly<MutableCompiledRouteBucket> & {
    readonly allowHeader: string;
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

export function createMutableCompiledRouteBucket(path: string): MutableCompiledRouteBucket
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

export function finaliseCompiledRouteBucket(bucket: MutableCompiledRouteBucket): CompiledRouteBucket
{
    return Object.freeze({
        path: bucket.path,
        methodMask: bucket.methodMask,
        allowHeader: buildAllowHeader(bucket.methodMask),
        get: bucket.get,
        head: bucket.head,
        post: bucket.post,
        put: bucket.put,
        patch: bucket.patch,
        delete: bucket.delete,
        options: bucket.options,
    });
}

export function assignRouteToBucket(bucket: MutableCompiledRouteBucket, record: CompiledRouteRecord): void
{
    const routeSlot = resolveRouteSlot(record.definition.method);

    if (routeSlot === null)
    {
        throw new Error(`Unsupported route method: ${record.definition.method}`);
    }

    if (bucket[routeSlot] !== null)
    {
        throw new Error(`Duplicate route registration detected for ${record.definition.method} ${record.definition.path}.`);
    }

    bucket[routeSlot] = record;
    bucket.methodMask |= resolveRouteMethodMask(record.definition.method);

    if (record.definition.method === HttpMethod.GET)
    {
        bucket.methodMask |= resolveRouteMethodMask(HttpMethod.HEAD);
    }
}

export function resolveCompiledRouteRecord(
    bucket: CompiledRouteBucket,
    method: HttpMethod
): CompiledRouteRecord | null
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

        if ((methodMask & orderedRouteMethodMask) !== 0)
        {
            allowedMethods.push(orderedRouteMethod);
        }
    }

    return allowedMethods.join(", ");
}
