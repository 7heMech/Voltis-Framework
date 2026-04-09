import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import { joinRoutePaths } from "@voltis/modules/Http/Routing/RoutePath";
import type { RouteDefinitionMetadata } from "@voltis/modules/Http/Routing/Types/RouteDefinition";
import type { RouteGroupOptions } from "@voltis/modules/Http/Routing/Types/RouteGroupOptions";
import {
    type InferRoutePathParams,
    type JoinRoutePaths,
} from "@voltis/modules/Http/Routing/Types/RoutePathParams";
import type { RouteHandler } from "@voltis/modules/Http/Routing/Types/RouteHandler";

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
    private readonly metadata: RouteGroupMetadata;

    public constructor(
        routeDefinitionRegistrar: RouteDefinitionRegistrar,
        metadata: RouteGroupMetadata
    )
    {
        this.routeDefinitionRegistrar = routeDefinitionRegistrar;
        this.metadata = metadata;
    }

    public static createRoot(routeDefinitionRegistrar: RouteDefinitionRegistrar): RouteGroupRegistrar<"">
    {
        return new RouteGroupRegistrar(routeDefinitionRegistrar, {
            prefix: "/",
            namePrefix: null,
            domain: null,
            subdomain: null,
        });
    }

    public get<const Path extends string>(
        path: Path,
        handler: RouteHandler<InferRoutePathParams<JoinRoutePaths<ResolvedPrefix, Path>>>
    ): this
    {
        this.registerGroupedRoute(HttpMethod.GET, path, handler as RouteHandler);
        return this;
    }

    public head<const Path extends string>(
        path: Path,
        handler: RouteHandler<InferRoutePathParams<JoinRoutePaths<ResolvedPrefix, Path>>>
    ): this
    {
        this.registerGroupedRoute(HttpMethod.HEAD, path, handler as RouteHandler);
        return this;
    }

    public post<const Path extends string>(
        path: Path,
        handler: RouteHandler<InferRoutePathParams<JoinRoutePaths<ResolvedPrefix, Path>>>
    ): this
    {
        this.registerGroupedRoute(HttpMethod.POST, path, handler as RouteHandler);
        return this;
    }

    public put<const Path extends string>(
        path: Path,
        handler: RouteHandler<InferRoutePathParams<JoinRoutePaths<ResolvedPrefix, Path>>>
    ): this
    {
        this.registerGroupedRoute(HttpMethod.PUT, path, handler as RouteHandler);
        return this;
    }

    public patch<const Path extends string>(
        path: Path,
        handler: RouteHandler<InferRoutePathParams<JoinRoutePaths<ResolvedPrefix, Path>>>
    ): this
    {
        this.registerGroupedRoute(HttpMethod.PATCH, path, handler as RouteHandler);
        return this;
    }

    public delete<const Path extends string>(
        path: Path,
        handler: RouteHandler<InferRoutePathParams<JoinRoutePaths<ResolvedPrefix, Path>>>
    ): this
    {
        this.registerGroupedRoute(HttpMethod.DELETE, path, handler as RouteHandler);
        return this;
    }

    public options<const Path extends string>(
        path: Path,
        handler: RouteHandler<InferRoutePathParams<JoinRoutePaths<ResolvedPrefix, Path>>>
    ): this
    {
        this.registerGroupedRoute(HttpMethod.OPTIONS, path, handler as RouteHandler);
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
        const groupOptions = this.resolveRouteGroupOptions(prefixOrOptions);
        const childRouteGroupMetadata = this.createChildRouteGroupMetadata(groupOptions);
        const childRouteGroupRegistrar = new RouteGroupRegistrar<JoinRoutePaths<ResolvedPrefix, Prefix>>(
            this.routeDefinitionRegistrar,
            childRouteGroupMetadata
        );

        // Call the registerRoutes callback with the child route group registrar.
        registerRoutes(childRouteGroupRegistrar);

        return this;
    }

    private registerGroupedRoute(method: HttpMethod, path: string, handler: RouteHandler): void
    {
        const resolvedRoutePath = joinRoutePaths(this.metadata.prefix, path);

        this.routeDefinitionRegistrar(
            method,
            resolvedRoutePath,
            handler,
            this.createRouteDefinitionMetadata()
        );
    }

    private createRouteDefinitionMetadata(): RouteDefinitionMetadata
    {
        return {
            namePrefix: this.metadata.namePrefix,
            domain: this.metadata.domain,
            subdomain: this.metadata.subdomain,
        };
    }

    private createChildRouteGroupMetadata(groupOptions: RouteGroupOptions): RouteGroupMetadata
    {
        return {
            prefix: joinRoutePaths(this.metadata.prefix, groupOptions.prefix ?? "/"),
            namePrefix: this.mergeRouteNamePrefixes(this.metadata.namePrefix, groupOptions.name ?? null),
            domain: groupOptions.domain ?? this.metadata.domain,
            subdomain: groupOptions.subdomain ?? this.metadata.subdomain,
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
