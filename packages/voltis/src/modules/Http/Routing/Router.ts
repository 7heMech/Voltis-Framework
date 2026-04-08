import type { Context } from "@voltis/modules/Http/Context";
import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { DynamicRouteMatcher } from "@voltis/modules/Http/Routing/Dynamic/DynamicRouteMatcher";
import { materialiseMatchedRouteParameters } from "@voltis/modules/Http/Routing/Internal/CompiledRouteMatch";
import { resolveCompiledRouteRecord } from "@voltis/modules/Http/Routing/Internal/CompiledRouteBucket";
import { normaliseRoutePath } from "@voltis/modules/Http/Routing/RoutePath";
import { RouteCompiler } from "@voltis/modules/Http/Routing/RouteCompiler";
import { RouteGroupRegistrar } from "@voltis/modules/Http/Routing/RouteGroupRegistrar";
import { RegexRouteMatcher } from "@voltis/modules/Http/Routing/RegexRouteMatcher";
import { StaticRouteTable } from "@voltis/modules/Http/Routing/StaticRouteTable";
import type { RouteDefinition } from "@voltis/modules/Http/Routing/Types/RouteDefinition";
import type { RouteDefinitionMetadata } from "@voltis/modules/Http/Routing/Types/RouteDefinition";
import type { RouteGroupOptions } from "@voltis/modules/Http/Routing/Types/RouteGroupOptions";
import type { RouteHandler } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import type { InferRoutePathParams, JoinRoutePaths } from "@voltis/modules/Http/Routing/Types/RoutePathParams";

export type RouteDispatchResult =
    | {
        status: "matched";
    }
    | {
        status: "not-found";
    }
    | {
        status: "method-not-allowed";
        allowHeader: string;
    }
    | {
        status: "redirect";
        location: string;
        statusCode: HttpStatus;
    };

const routeMatchedResult = Object.freeze({
    status: "matched",
}) as RouteDispatchResult;

const routeNotFoundResult = Object.freeze({
    status: "not-found",
}) as RouteDispatchResult;

const rootRouteDefinitionMetadata = Object.freeze({
    namePrefix: null,
    domain: null,
    subdomain: null,
}) as RouteDefinitionMetadata;

export class Router
{
    private readonly routeDefinitions: RouteDefinition[] = [];
    private readonly routeGroupRegistrar: RouteGroupRegistrar<"">;
    private staticRouteTable: StaticRouteTable | null = null;
    private dynamicRouteMatcher: DynamicRouteMatcher | null = null;
    private regexRouteMatcher: RegexRouteMatcher | null = null;
    private compiledRouteCount: number = 0;
    private compiled: boolean = false;

    public constructor()
    {
        this.routeGroupRegistrar = RouteGroupRegistrar.createRoot(this.registerRouteDefinition.bind(this));
    }

    public get<const Path extends string>(
        path: Path,
        handler: RouteHandler<InferRoutePathParams<JoinRoutePaths<"", Path>>>
    ): this;
    public get(path: string, handler: RouteHandler): this
    {
        this.registerRouteDefinition(HttpMethod.GET, path, handler, rootRouteDefinitionMetadata);
        return this;
    }

    public head<const Path extends string>(
        path: Path,
        handler: RouteHandler<InferRoutePathParams<JoinRoutePaths<"", Path>>>
    ): this;
    public head(path: string, handler: RouteHandler): this
    {
        this.registerRouteDefinition(HttpMethod.HEAD, path, handler, rootRouteDefinitionMetadata);
        return this;
    }

    public post<const Path extends string>(
        path: Path,
        handler: RouteHandler<InferRoutePathParams<JoinRoutePaths<"", Path>>>
    ): this;
    public post(path: string, handler: RouteHandler): this
    {
        this.registerRouteDefinition(HttpMethod.POST, path, handler, rootRouteDefinitionMetadata);
        return this;
    }

    public put<const Path extends string>(
        path: Path,
        handler: RouteHandler<InferRoutePathParams<JoinRoutePaths<"", Path>>>
    ): this;
    public put(path: string, handler: RouteHandler): this
    {
        this.registerRouteDefinition(HttpMethod.PUT, path, handler, rootRouteDefinitionMetadata);
        return this;
    }

    public patch<const Path extends string>(
        path: Path,
        handler: RouteHandler<InferRoutePathParams<JoinRoutePaths<"", Path>>>
    ): this;
    public patch(path: string, handler: RouteHandler): this
    {
        this.registerRouteDefinition(HttpMethod.PATCH, path, handler, rootRouteDefinitionMetadata);
        return this;
    }

    public delete<const Path extends string>(
        path: Path,
        handler: RouteHandler<InferRoutePathParams<JoinRoutePaths<"", Path>>>
    ): this;
    public delete(path: string, handler: RouteHandler): this
    {
        this.registerRouteDefinition(HttpMethod.DELETE, path, handler, rootRouteDefinitionMetadata);
        return this;
    }

    public options<const Path extends string>(
        path: Path,
        handler: RouteHandler<InferRoutePathParams<JoinRoutePaths<"", Path>>>
    ): this;
    public options(path: string, handler: RouteHandler): this
    {
        this.registerRouteDefinition(HttpMethod.OPTIONS, path, handler, rootRouteDefinitionMetadata);
        return this;
    }

    public group<const Prefix extends string>(
        prefix: Prefix,
        registerRoutes: (group: RouteGroupRegistrar<JoinRoutePaths<"", Prefix>>) => void
    ): this;
    public group<const Prefix extends string>(
        options: RouteGroupOptions<Prefix>,
        registerRoutes: (group: RouteGroupRegistrar<JoinRoutePaths<"", Prefix>>) => void
    ): this;
    public group<const Prefix extends string>(
        prefixOrOptions: Prefix | RouteGroupOptions<Prefix>,
        registerRoutes: (group: RouteGroupRegistrar<JoinRoutePaths<"", Prefix>>) => void
    ): this
    {
        // The branches look identical but are required for TypeScript to narrow
        // the union type and resolve the correct RouteGroupRegistrar overload.
        if (typeof prefixOrOptions === "string")
        {
            this.routeGroupRegistrar.group(prefixOrOptions, registerRoutes);
        }
        else
        {
            this.routeGroupRegistrar.group(prefixOrOptions, registerRoutes);
        }

        return this;
    }

    public compile(): this
    {
        if (this.compiled)
        {
            return this;
        }

        const compiledRouterArtifacts = new RouteCompiler(this.routeDefinitions).compile();

        this.staticRouteTable = compiledRouterArtifacts.staticRouteTable;
        this.dynamicRouteMatcher = compiledRouterArtifacts.dynamicRouteMatcher;
        this.regexRouteMatcher = compiledRouterArtifacts.regexRouteMatcher;
        this.compiledRouteCount = compiledRouterArtifacts.compiledRouteCount;
        this.compiled = true;

        return this;
    }

    public count(): number
    {
        if (this.compiled)
        {
            return this.compiledRouteCount;
        }

        return this.routeDefinitions.length;
    }

    public async dispatch(context: Context): Promise<RouteDispatchResult>
    {
        context.request.clearMatchedRoute();
        const compiledRouteMatch = this.findCompiledRouteMatch(context.request.normalisedPath);

        if (compiledRouteMatch === null)
        {
            return routeNotFoundResult;
        }

        if (context.request.shouldRedirectTrailingSlash)
        {
            return {
                status: "redirect",
                location: context.request.normalisedPathWithQueryString,
                statusCode: HttpStatus.PERMANENT_REDIRECT,
            };
        }

        const compiledRouteRecord = resolveCompiledRouteRecord(compiledRouteMatch.bucket, context.request.method);

        if (compiledRouteRecord === null)
        {
            return {
                status: "method-not-allowed",
                allowHeader: compiledRouteMatch.bucket.allowHeader,
            };
        }

        const routeParameters = materialiseMatchedRouteParameters(compiledRouteMatch, compiledRouteRecord);

        context.request.setMatchedRoute(
            compiledRouteRecord.definition.method,
            compiledRouteRecord.definition.path,
            routeParameters
        );

        await compiledRouteRecord.definition.handler(context);

        return routeMatchedResult;
    }

    private registerRouteDefinition(
        method: HttpMethod,
        path: string,
        handler: RouteHandler,
        metadata: RouteDefinitionMetadata
    ): void
    {
        if (this.compiled)
        {
            throw new Error("Cannot register routes after the router has been compiled.");
        }

        const routeDefinition: RouteDefinition = Object.freeze({
            method: method,
            path: normaliseRoutePath(path),
            handler: handler as RouteHandler,
            name: null,
            metadata: Object.freeze({
                namePrefix: metadata.namePrefix,
                domain: metadata.domain,
                subdomain: metadata.subdomain,
            }),
        });

        this.routeDefinitions.push(routeDefinition);
    }

    private findCompiledRouteMatch(path: string)
    {
        const staticRouteMatch = this.requireStaticRouteTable().findMatch(path);

        if (staticRouteMatch !== null)
        {
            return staticRouteMatch;
        }

        const dynamicRouteMatch = this.requireDynamicRouteMatcher().findMatch(path);

        if (dynamicRouteMatch !== null)
        {
            return dynamicRouteMatch;
        }

        return this.requireRegexRouteMatcher().findMatch(path);
    }

    private requireStaticRouteTable(): StaticRouteTable
    {
        if (this.staticRouteTable === null)
        {
            throw new Error("Cannot dispatch requests before the router has been compiled.");
        }

        return this.staticRouteTable;
    }

    private requireDynamicRouteMatcher(): DynamicRouteMatcher
    {
        if (this.dynamicRouteMatcher === null)
        {
            throw new Error("Cannot dispatch requests before the router has been compiled.");
        }

        return this.dynamicRouteMatcher;
    }

    private requireRegexRouteMatcher(): RegexRouteMatcher
    {
        if (this.regexRouteMatcher === null)
        {
            throw new Error("Cannot dispatch requests before the router has been compiled.");
        }

        return this.regexRouteMatcher;
    }
}
