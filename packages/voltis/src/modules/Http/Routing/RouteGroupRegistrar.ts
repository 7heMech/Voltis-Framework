import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import { joinRoutePaths } from "@voltis/modules/Http/Routing/RoutePath";
import { RouteDefinitionBuilder } from "@voltis/modules/Http/Routing/RouteDefinitionBuilder";
import type { RouteDefinitionMetadata } from "@voltis/modules/Http/Routing/Types/RouteDefinition";
import type { RouteGroupOptions } from "@voltis/modules/Http/Routing/Types/RouteGroupOptions";
import {
    cloneRouteMiddlewareDefinition,
    createEmptyRouteMiddlewareDefinition,
} from "@voltis/modules/Http/Routing/Types/RouteMiddleware";
import {
    type InferRoutePathParams,
    type JoinRoutePaths,
} from "@voltis/modules/Http/Routing/Types/RoutePathParams";
import type { RouteHandler } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import {
    resolveMiddlewareClass,
    type MiddlewareReference,
} from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";

type RouteDefinitionRegistrar = (
    method: HttpMethod,
    path: string,
    handler: RouteHandler,
    metadata: RouteDefinitionMetadata
) => void;

type RouteGroupMetadata = RouteDefinitionMetadata & {
    prefix: string;
};

export class RouteGroupRegistrar<ResolvedPrefix extends string = "">
{
    private readonly routeDefinitionRegistrar: RouteDefinitionRegistrar;
    private readonly routeMutationGuard: () => void;
    private readonly metadata: RouteGroupMetadata;

    public constructor(
        routeDefinitionRegistrar: RouteDefinitionRegistrar,
        routeMutationGuard: () => void,
        metadata: RouteGroupMetadata
    )
    {
        this.routeDefinitionRegistrar = routeDefinitionRegistrar;
        this.routeMutationGuard = routeMutationGuard;
        this.metadata = metadata;
    }

    public static createRoot(
        routeDefinitionRegistrar: RouteDefinitionRegistrar,
        routeMutationGuard: () => void = () => undefined
    ): RouteGroupRegistrar<"">
    {
        return new RouteGroupRegistrar(routeDefinitionRegistrar, routeMutationGuard, {
            prefix: "/",
            namePrefix: null,
            domain: null,
            subdomain: null,
            middleware: createEmptyRouteMiddlewareDefinition(),
        });
    }

    public get<const Path extends string>(
        path: Path,
        handler: RouteHandler<InferRoutePathParams<JoinRoutePaths<ResolvedPrefix, Path>>>
    ): RouteDefinitionBuilder
    {
        return this.registerGroupedRoute(HttpMethod.GET, path, handler as RouteHandler);
    }

    public head<const Path extends string>(
        path: Path,
        handler: RouteHandler<InferRoutePathParams<JoinRoutePaths<ResolvedPrefix, Path>>>
    ): RouteDefinitionBuilder
    {
        return this.registerGroupedRoute(HttpMethod.HEAD, path, handler as RouteHandler);
    }

    public post<const Path extends string>(
        path: Path,
        handler: RouteHandler<InferRoutePathParams<JoinRoutePaths<ResolvedPrefix, Path>>>
    ): RouteDefinitionBuilder
    {
        return this.registerGroupedRoute(HttpMethod.POST, path, handler as RouteHandler);
    }

    public put<const Path extends string>(
        path: Path,
        handler: RouteHandler<InferRoutePathParams<JoinRoutePaths<ResolvedPrefix, Path>>>
    ): RouteDefinitionBuilder
    {
        return this.registerGroupedRoute(HttpMethod.PUT, path, handler as RouteHandler);
    }

    public patch<const Path extends string>(
        path: Path,
        handler: RouteHandler<InferRoutePathParams<JoinRoutePaths<ResolvedPrefix, Path>>>
    ): RouteDefinitionBuilder
    {
        return this.registerGroupedRoute(HttpMethod.PATCH, path, handler as RouteHandler);
    }

    public delete<const Path extends string>(
        path: Path,
        handler: RouteHandler<InferRoutePathParams<JoinRoutePaths<ResolvedPrefix, Path>>>
    ): RouteDefinitionBuilder
    {
        return this.registerGroupedRoute(HttpMethod.DELETE, path, handler as RouteHandler);
    }

    public options<const Path extends string>(
        path: Path,
        handler: RouteHandler<InferRoutePathParams<JoinRoutePaths<ResolvedPrefix, Path>>>
    ): RouteDefinitionBuilder
    {
        return this.registerGroupedRoute(HttpMethod.OPTIONS, path, handler as RouteHandler);
    }

    public middleware(...middlewareReferences: MiddlewareReference[]): this
    {
        this.routeMutationGuard();
        this.metadata.middleware.before.push(...middlewareReferences);
        return this;
    }

    public afterMiddleware(...middlewareReferences: MiddlewareReference[]): this
    {
        this.routeMutationGuard();
        this.metadata.middleware.after.push(...middlewareReferences);
        return this;
    }

    public withoutMiddleware(...middlewareReferences: MiddlewareReference[]): this
    {
        this.routeMutationGuard();
        this.metadata.middleware.excluded.push(
            ...middlewareReferences.map((middlewareReference) => {
                return resolveMiddlewareClass(middlewareReference);
            })
        );

        return this;
    }

    public group<const Prefix extends string>(
        prefix: Prefix,
        registerRoutes: (group: RouteGroupRegistrar<JoinRoutePaths<ResolvedPrefix, Prefix>>) => void
    ): this;
    public group<const Prefix extends string>(
        options: RouteGroupOptions<Prefix>,
        registerRoutes: (group: RouteGroupRegistrar<JoinRoutePaths<ResolvedPrefix, Prefix>>) => void
    ): this;
    public group<const Prefix extends string>(
        prefixOrOptions: Prefix | RouteGroupOptions<Prefix>,
        registerRoutes: (group: RouteGroupRegistrar<JoinRoutePaths<ResolvedPrefix, Prefix>>) => void
    ): this
    {
        this.routeMutationGuard();
        const groupOptions = this.resolveRouteGroupOptions(prefixOrOptions);
        const childRouteGroupMetadata = this.createChildRouteGroupMetadata(groupOptions);
        const childRouteGroupRegistrar = new RouteGroupRegistrar<JoinRoutePaths<ResolvedPrefix, Prefix>>(
            this.routeDefinitionRegistrar,
            this.routeMutationGuard,
            childRouteGroupMetadata
        );

        // Call the registerRoutes callback with the child route group registrar.
        registerRoutes(childRouteGroupRegistrar);

        return this;
    }

    private registerGroupedRoute(method: HttpMethod, path: string, handler: RouteHandler): RouteDefinitionBuilder
    {
        const resolvedRoutePath = joinRoutePaths(this.metadata.prefix, path);
        const routeDefinitionMetadata = this.createRouteDefinitionMetadata();

        this.routeDefinitionRegistrar(
            method,
            resolvedRoutePath,
            handler,
            routeDefinitionMetadata
        );

        return new RouteDefinitionBuilder(routeDefinitionMetadata.middleware, this.routeMutationGuard);
    }

    private createRouteDefinitionMetadata(): RouteDefinitionMetadata
    {
        return {
            namePrefix: this.metadata.namePrefix,
            domain: this.metadata.domain,
            subdomain: this.metadata.subdomain,
            middleware: cloneRouteMiddlewareDefinition(this.metadata.middleware),
        };
    }

    private createChildRouteGroupMetadata(groupOptions: RouteGroupOptions): RouteGroupMetadata
    {
        return {
            prefix: joinRoutePaths(this.metadata.prefix, groupOptions.prefix ?? "/"),
            namePrefix: this.mergeRouteNamePrefixes(this.metadata.namePrefix, groupOptions.name ?? null),
            domain: groupOptions.domain ?? this.metadata.domain,
            subdomain: groupOptions.subdomain ?? this.metadata.subdomain,
            middleware: cloneRouteMiddlewareDefinition(this.metadata.middleware),
        };
    }

    private resolveRouteGroupOptions<Prefix extends string>(
        prefixOrOptions: Prefix | RouteGroupOptions<Prefix>
    ): RouteGroupOptions<Prefix>
    {
        if (typeof prefixOrOptions === "string")
        {
            return {
                prefix: prefixOrOptions,
            };
        }

        return prefixOrOptions;
    }

    private mergeRouteNamePrefixes(
        parentNamePrefix: string | null,
        childNamePrefix: string | null
    ): string | null
    {
        if (parentNamePrefix === null)
        {
            return childNamePrefix;
        }

        if (childNamePrefix === null)
        {
            return parentNamePrefix;
        }

        return `${parentNamePrefix}.${childNamePrefix}`;
    }
}
