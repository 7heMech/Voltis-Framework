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
import {
    cloneRouteInputTransformsDefinition,
    createEmptyRouteInputTransformsDefinition,
} from "@voltis/modules/Http/Routing/Types/RouteInputTransforms";
import {
    cloneRouteCorsDefinition,
    createInheritedRouteCorsDefinition,
} from "@voltis/modules/Http/Cors/Types/RouteCors";
import {
    cloneRouteBodyLimit,
    createInheritedRouteBodyLimit,
} from "@voltis/modules/Http/Routing/Types/RouteBodyLimit";
import type { RouteDefinition, RouteDefinitionMetadata } from "@voltis/modules/Http/Routing/Types/RouteDefinition";
import type { RoutePlainHandler } from "@voltis/modules/Http/Routing/Types/RouteHandler";

// Annotated rather than as-cast so TypeScript enforces structural
// completeness: the next required field added to RouteDefinitionMetadata
// fails compilation here instead of becoming a latent undefined in every
// helper-built route.
export const defaultRouteDefinitionMetadata: RouteDefinitionMetadata = Object.freeze({
    namePrefix: null,
    name: null,
    domain: null,
    subdomain: null,
    middleware: createEmptyRouteMiddlewareDefinition(),
    inputTransforms: createEmptyRouteInputTransformsDefinition(),
    cors: createInheritedRouteCorsDefinition(),
    produces: [],
    bodyLimit: createInheritedRouteBodyLimit(),
    allowEncodedSlashes: false,
});

const noopRouteHandler: RoutePlainHandler = (context) => context.response.empty();

export function createRouteDefinition(
    method: HttpMethod,
    path: string,
    metadata: Partial<RouteDefinitionMetadata> = {},
    handler: RouteDefinition["handler"] = noopRouteHandler
): RouteDefinition
{
    const routeDefinitionMetadata: RouteDefinitionMetadata = Object.freeze({
        ...defaultRouteDefinitionMetadata,
        ...metadata,
        middleware: cloneRouteMiddlewareDefinition(
            metadata.middleware ?? defaultRouteDefinitionMetadata.middleware
        ),
        inputTransforms: cloneRouteInputTransformsDefinition(
            metadata.inputTransforms ?? defaultRouteDefinitionMetadata.inputTransforms
        ),
        cors: cloneRouteCorsDefinition(
            metadata.cors ?? defaultRouteDefinitionMetadata.cors
        ),
        bodyLimit: cloneRouteBodyLimit(
            metadata.bodyLimit ?? defaultRouteDefinitionMetadata.bodyLimit
        ),
    });

    return Object.freeze({
        method: method,
        path: normaliseRoutePath(path),
        handler: handler,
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
