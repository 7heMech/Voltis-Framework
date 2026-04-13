import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import {
    DynamicRoutePatternCompiler,
} from "@voltis/modules/Http/Routing/Dynamic/DynamicRoutePatternCompiler";
import type { DynamicRouteCompileEntry } from "@voltis/modules/Http/Routing/Dynamic/DynamicRouteCompiler";
import { normaliseRoutePath } from "@voltis/modules/Http/Routing/RoutePath";
import {
    cloneRouteMiddlewareDefinition,
    createEmptyRouteMiddlewareDefinition,
} from "@voltis/modules/Http/Routing/Types/RouteMiddleware";
import type { RouteDefinition, RouteDefinitionMetadata } from "@voltis/modules/Http/Routing/Types/RouteDefinition";
import type { RouteHandler } from "@voltis/modules/Http/Routing/Types/RouteHandler";

export const defaultRouteDefinitionMetadata = Object.freeze({
    namePrefix: null,
    domain: null,
    subdomain: null,
    middleware: createEmptyRouteMiddlewareDefinition(),
}) as RouteDefinitionMetadata;

const noopRouteHandler: RouteHandler = () => {
    return undefined;
};

export function createRouteDefinition(
    method: HttpMethod,
    path: string,
    metadata: Partial<RouteDefinitionMetadata> = {}
): RouteDefinition
{
    const routeDefinitionMetadata: RouteDefinitionMetadata = Object.freeze({
        ...defaultRouteDefinitionMetadata,
        ...metadata,
        middleware: cloneRouteMiddlewareDefinition(
            metadata.middleware ?? defaultRouteDefinitionMetadata.middleware
        ),
    });

    return Object.freeze({
        method: method,
        path: normaliseRoutePath(path),
        handler: noopRouteHandler,
        name: null,
        metadata: routeDefinitionMetadata,
    });
}

export function createDynamicRouteCompileEntry(
    method: HttpMethod,
    path: string,
    compiledPath: string | null = null
): DynamicRouteCompileEntry
{
    const routePatternCompiler = new DynamicRoutePatternCompiler();
    const routePatternVariants = routePatternCompiler.compile(path);
    const selectedRoutePatternVariant = compiledPath === null
        ? routePatternVariants[routePatternVariants.length - 1]
        : routePatternVariants.find((routePatternVariant) => {
            return routePatternVariant.matchPath === compiledPath;
        });

    if (selectedRoutePatternVariant === undefined)
    {
        throw new Error(`Could not resolve a compiled route variant for ${path}.`);
    }

    return Object.freeze({
        record: Object.freeze({
            definition: createRouteDefinition(method, path),
            compiledPath: selectedRoutePatternVariant.matchPath,
            parameterNames: selectedRoutePatternVariant.parameterNames,
            priorityVector: selectedRoutePatternVariant.specificityVector,
        }),
        variant: selectedRoutePatternVariant,
    });
}
