import type { Context } from "#voltis/modules/Http/Context";
import { HttpMethod } from "#voltis/modules/Http/Enums/HttpMethod";
import { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import { MiddlewareResolver } from "#voltis/modules/Http/Middleware/MiddlewareResolver";
import { MiddlewareRunner } from "#voltis/modules/Http/Middleware/MiddlewareRunner";
import { MiddlewareStackBuilder } from "#voltis/modules/Http/Middleware/MiddlewareStackBuilder";
import { MiddlewareGroupRegistry } from "#voltis/modules/Http/Middleware/MiddlewareGroupRegistry";
import { MiddlewareAliasRegistry } from "#voltis/modules/Http/Middleware/MiddlewareAliasRegistry";
import type { RequestScopedInstanceStore } from "#voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { createInheritedRouteCorsDefinition } from "#voltis/modules/Http/Cors/Helpers/createInheritedRouteCorsDefinition";
import { createInheritedRouteSecurityHeadersDefinition } from "#voltis/modules/Http/SecurityHeaders/Helpers/createInheritedRouteSecurityHeadersDefinition";
import { DynamicRouteMatcher } from "#voltis/modules/Http/Routing/Dynamic/DynamicRouteMatcher";
import type { CompiledRouteMatch } from "#voltis/modules/Http/Routing/Internal/CompiledRouteMatch";
import { materialiseMatchedRouteParameters } from "#voltis/modules/Http/Routing/Internal/CompiledRouteMatch";
import { resolveCompiledRouteRecord } from "#voltis/modules/Http/Routing/Internal/CompiledRouteBucket";
import type { CompiledRouteRecord } from "#voltis/modules/Http/Routing/Internal/CompiledRouteRecord";
import { MatchedRouteHandle } from "#voltis/modules/Http/Routing/Internal/MatchedRouteHandle";
import { createInheritedRouteBodyLimit } from "#voltis/modules/Http/Routing/Helpers/createInheritedRouteBodyLimit";
import { RouteDefinitionBuilder } from "#voltis/modules/Http/Routing/RouteDefinitionBuilder";
import { normaliseRoutePath } from "#voltis/modules/Http/Routing/RoutePath";
import { RouteCompiler } from "#voltis/modules/Http/Routing/RouteCompiler";
import { NamedRouteRegistry } from "#voltis/modules/Http/Routing/NamedRouteRegistry";
import { ControllerActionRouteIndex } from "#voltis/modules/Http/Routing/ControllerActionRouteIndex";
import { RouteName } from "#voltis/modules/Http/Routing/RouteName";
import { RouteGroupRegistrar } from "#voltis/modules/Http/Routing/RouteGroupRegistrar";
import { DuplicateFallbackRouteError } from "#voltis/modules/Http/Routing/Errors/DuplicateFallbackRouteError";
import { RegexRouteMatcher } from "#voltis/modules/Http/Routing/RegexRouteMatcher";
import { StaticRouteTable } from "#voltis/modules/Http/Routing/StaticRouteTable";
import { SameOriginPath } from "#voltis/modules/Http/Url/SameOriginPath";
import { isControllerActionReference } from "#voltis/modules/Http/Controllers/ControllerActionReference";
import type { RouteDefinition } from "#voltis/modules/Http/Routing/Types/RouteDefinition";
import type { ServedRoute } from "#voltis/modules/Http/Routing/Types/ServedRoute";
import type { MiddlewareGlobalRegistry } from "#voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { asResolvedMiddlewareIdentity } from "#voltis/modules/Http/Routing/Helpers/asResolvedMiddlewareIdentity";
import type { RouteDefinitionMetadata } from "#voltis/modules/Http/Routing/Types/RouteDefinition";
import type { RouteGroupOptions } from "#voltis/modules/Http/Routing/Types/RouteGroupOptions";
import type { RouteHandler, RoutePlainHandler } from "#voltis/modules/Http/Routing/Types/RouteHandler";
import { PlainHandlerInvoker } from "#voltis/modules/Http/Routing/PlainHandlerInvoker";
import { createEmptyRouteMiddlewareDefinition } from "#voltis/modules/Http/Routing/Helpers/createEmptyRouteMiddlewareDefinition";
import { createEmptyRouteInputTransformsDefinition } from "#voltis/modules/Http/Routing/Helpers/createEmptyRouteInputTransformsDefinition";
import type { InferRoutePathParams, JoinRoutePaths } from "#voltis/modules/Http/Routing/Types/RoutePathParams";
import type { MiddlewareReference } from "#voltis/modules/Http/Middleware/Types/MiddlewareReference";
import { resolveMiddlewareIdentity } from "#voltis/modules/Http/Middleware/Types/MiddlewareReference";
import type { MiddlewareIdentity } from "#voltis/modules/Http/Middleware/Types/MiddlewareReference";
import type { MiddlewareRouteReference } from "#voltis/modules/Http/Middleware/Types/MiddlewareRouteReference";
import type { MiddlewareGroupKey } from "#voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";
import type { MiddlewareAliasKey } from "#voltis/modules/Http/Middleware/Types/MiddlewareAliasKey";

/**
 * Callback the router invokes to dispatch a matched route's handler after its middleware
 * stack has run. Callers (typically `HttpKernel`) provide an implementation that knows how
 * to dispatch both plain function handlers and `ControllerActionReference` objects, while
 * the router itself stays focused on routing concerns and holds no knowledge of controllers
 * or the service container.
 *
 * Handlers return the `HttpResponse` they produced. The invoker propagates that value up
 * so `HttpKernel` can finalise the HTTP response from the handler's return rather than
 * from a mutation-observation side channel.
 */
export type RouteHandlerInvoker = (handler: RouteHandler, context: Context) => Promise<HttpResponse>;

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

const routeMatchedResult = Object.freeze({ status: "matched" as const });

const routeNotFoundResult = Object.freeze({ status: "not-found" as const });

export type RouteResolveResult =
    | {
        status: "matched";
        handle: MatchedRouteHandle;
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

export type PreflightRouteResolveResult =
    | {
        status: "matched";
        handle: MatchedRouteHandle;
        allowHeader: string;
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

type ResolvedRouteMethod =
    | {
        status: "matched";
        handle: MatchedRouteHandle;
        compiledRouteMatch: CompiledRouteMatch;
        compiledRouteRecord: CompiledRouteRecord;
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

function createRootRouteDefinitionMetadata(produces: string[]): RouteDefinitionMetadata
{
    return {
        namePrefix: null,
        name: null,
        domain: null,
        subdomain: null,
        middleware: createEmptyRouteMiddlewareDefinition(),
        inputTransforms: createEmptyRouteInputTransformsDefinition(),
        cors: createInheritedRouteCorsDefinition(),
        securityHeaders: createInheritedRouteSecurityHeadersDefinition(),
        produces: produces,
        bodyLimit: createInheritedRouteBodyLimit(),
        allowEncodedSlashes: false,
    };
}

export class Router
{
    // Default invoker used when `Router.dispatch` or `Router.executeMatchedRoute` is
    // called without one — most commonly by tests and advanced extension callers.
    // Only supports plain function handlers; throws a clear error if it encounters a
    // controller action reference, directing the caller to use HttpKernel (which
    // provides a proper invoker that can dispatch controller actions via the
    // container).
    private static readonly plainHandlerInvoker = new PlainHandlerInvoker();

    private static readonly defaultPlainHandlerInvoker: RouteHandlerInvoker = async (handler, context) => {

        if (isControllerActionReference(handler))
        {
            throw new Error(
                "Router.dispatch() cannot dispatch a controller action reference without an explicit RouteHandlerInvoker. " +
                "HttpKernel provides one during normal request handling — tests that need controller dispatch should pass one explicitly."
            );
        }

        return Router.plainHandlerInvoker.invoke(handler as RoutePlainHandler, context);
    };

    /**
     * What a fallback route's definition carries where a route's path
     * pattern would be. A fallback has no path of its own, since it
     * answers at every path no route matched, and this is what a
     * warning or an error message names it by.
     */
    private static readonly FALLBACK_ROUTE_LABEL: string = "(fallback)";

    private readonly routeDefinitions: RouteDefinition[] = [];
    // The application's fallback route, kept apart from the route
    // definitions: it has no path to compile, no name and no URL, and
    // answers only once every route has failed to match.
    private fallbackRouteDefinition: RouteDefinition | null = null;
    private fallbackRouteRecord: CompiledRouteRecord | null = null;
    private readonly routeGroupRegistrar: RouteGroupRegistrar<"">;
    // Built by `compile()` — middleware resolution is container-mediated, and the
    // container only exists at boot time, after the Router itself is constructed.
    private middlewareRunner: MiddlewareRunner | null = null;
    private readonly middlewareStackBuilder: MiddlewareStackBuilder;
    private staticRouteTable: StaticRouteTable | null = null;
    private dynamicRouteMatcher: DynamicRouteMatcher | null = null;
    private regexRouteMatcher: RegexRouteMatcher | null = null;
    private namedRouteRegistryInstance: NamedRouteRegistry | null = null;
    private controllerActionRouteIndexInstance: ControllerActionRouteIndex | null = null;
    private compiledRouteCount: number = 0;
    private compiled: boolean = false;

    public constructor()
    {
        this.routeGroupRegistrar = RouteGroupRegistrar.createRoot(
            this.registerRouteDefinition.bind(this),
            this.ensureRoutesAreMutable.bind(this),
            this.registerFallbackRouteDefinition.bind(this)
        );
        this.middlewareStackBuilder = new MiddlewareStackBuilder();
    }

    public get<const Path extends string>(
        path: Path,
        handler: RouteHandler<InferRoutePathParams<JoinRoutePaths<"", Path>>>
    ): RouteDefinitionBuilder;
    public get(path: string, handler: RouteHandler): RouteDefinitionBuilder
    {
        return this.registerRootRoute(HttpMethod.GET, path, handler);
    }

    public head<const Path extends string>(
        path: Path,
        handler: RouteHandler<InferRoutePathParams<JoinRoutePaths<"", Path>>>
    ): RouteDefinitionBuilder;
    public head(path: string, handler: RouteHandler): RouteDefinitionBuilder
    {
        return this.registerRootRoute(HttpMethod.HEAD, path, handler);
    }

    public post<const Path extends string>(
        path: Path,
        handler: RouteHandler<InferRoutePathParams<JoinRoutePaths<"", Path>>>
    ): RouteDefinitionBuilder;
    public post(path: string, handler: RouteHandler): RouteDefinitionBuilder
    {
        return this.registerRootRoute(HttpMethod.POST, path, handler);
    }

    public put<const Path extends string>(
        path: Path,
        handler: RouteHandler<InferRoutePathParams<JoinRoutePaths<"", Path>>>
    ): RouteDefinitionBuilder;
    public put(path: string, handler: RouteHandler): RouteDefinitionBuilder
    {
        return this.registerRootRoute(HttpMethod.PUT, path, handler);
    }

    public patch<const Path extends string>(
        path: Path,
        handler: RouteHandler<InferRoutePathParams<JoinRoutePaths<"", Path>>>
    ): RouteDefinitionBuilder;
    public patch(path: string, handler: RouteHandler): RouteDefinitionBuilder
    {
        return this.registerRootRoute(HttpMethod.PATCH, path, handler);
    }

    public delete<const Path extends string>(
        path: Path,
        handler: RouteHandler<InferRoutePathParams<JoinRoutePaths<"", Path>>>
    ): RouteDefinitionBuilder;
    public delete(path: string, handler: RouteHandler): RouteDefinitionBuilder
    {
        return this.registerRootRoute(HttpMethod.DELETE, path, handler);
    }

    public options<const Path extends string>(
        path: Path,
        handler: RouteHandler<InferRoutePathParams<JoinRoutePaths<"", Path>>>
    ): RouteDefinitionBuilder;
    public options(path: string, handler: RouteHandler): RouteDefinitionBuilder
    {
        return this.registerRootRoute(HttpMethod.OPTIONS, path, handler);
    }

    /**
     * Register the application's fallback route: the handler that
     * answers a `GET` or `HEAD` request for a page (one whose `Accept`
     * header asks for HTML) when no route matched its path. A request
     * for anything else that matches no route, a script's `fetch()`, an
     * image or an API client among them, is answered with the `404` as
     * before, and a path that has routes for other methods keeps its
     * `405`.
     *
     * Registered here, the fallback runs the global middleware and no
     * group's. Register it in a group to give it that group's
     * middleware, which is how a page with no route gets a session:
     *
     *     router.group({ middleware: [HttpGroup.Web] }, (group) =>
     *     {
     *         group.fallback(AppShellController.notFound);
     *     });
     *
     * The status is the handler's own. The request it answers carries
     * no matched route: `request.route` is `null` and `request.params`
     * is empty. An application has one fallback: a second throws
     * `DuplicateFallbackRouteError`.
     */
    public fallback(handler: RouteHandler<Record<string, never>>): void
    {
        this.routeGroupRegistrar.fallback(handler);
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

    public compile(
        serviceContainer: ServiceContainer,
        groupRegistry: MiddlewareGroupRegistry = new MiddlewareGroupRegistry(),
        aliasRegistry: MiddlewareAliasRegistry = new MiddlewareAliasRegistry()
    ): this
    {
        if (this.compiled)
        {
            return this;
        }

        // Middleware resolution is container-mediated, so the runner is built here —
        // the first moment a container is guaranteed to exist — and dispatch guards
        // against running middleware on an uncompiled router.
        this.middlewareRunner = new MiddlewareRunner(new MiddlewareResolver(serviceContainer));

        this.expandAllRouteDefinitions(groupRegistry, aliasRegistry);
        this.freezeRouteDefinitions();
        const compiledRouterArtifacts = new RouteCompiler(this.routeDefinitions).compile();

        // The fallback has no path, so nothing of it is compiled: its
        // record exists to hand its definition to the dispatch that a
        // matched route goes through.
        if (this.fallbackRouteDefinition !== null)
        {
            this.fallbackRouteRecord = Object.freeze({
                definition: this.fallbackRouteDefinition,
                compiledPath: Router.FALLBACK_ROUTE_LABEL,
                parameterNames: Object.freeze([]),
                priorityVector: Object.freeze([]),
            });
        }

        this.staticRouteTable = compiledRouterArtifacts.staticRouteTable;
        this.dynamicRouteMatcher = compiledRouterArtifacts.dynamicRouteMatcher;
        this.regexRouteMatcher = compiledRouterArtifacts.regexRouteMatcher;
        this.compiledRouteCount = compiledRouterArtifacts.compiledRouteCount;
        this.namedRouteRegistryInstance = NamedRouteRegistry.build(this.routeDefinitions);
        this.controllerActionRouteIndexInstance = ControllerActionRouteIndex.build(this.routeDefinitions);
        this.compiled = true;

        return this;
    }

    /**
     * The compiled index of named routes, the lookup half of reverse routing
     * (`UrlGenerator.route(...)`). Available only after {@link compile}.
     */
    public namedRouteRegistry(): NamedRouteRegistry
    {
        if (this.namedRouteRegistryInstance === null)
        {
            throw new Error("Cannot access named routes before the router has been compiled.");
        }

        return this.namedRouteRegistryInstance;
    }

    /**
     * The compiled index of routes by controller action, backing
     * `UrlGenerator.action(...)`. Available only after {@link compile}.
     */
    public controllerActionRouteIndex(): ControllerActionRouteIndex
    {
        if (this.controllerActionRouteIndexInstance === null)
        {
            throw new Error("Cannot access controller-action routes before the router has been compiled.");
        }

        return this.controllerActionRouteIndexInstance;
    }

    /**
     * Whether a route with no parameters in its path answers `method` at
     * exactly `path`. The server asks this as it starts, to name the
     * routes a public file of the same path keeps requests from.
     */
    public hasStaticRoute(method: HttpMethod, path: string): boolean
    {
        const staticRouteMatch = this.requireStaticRouteTable().findMatch(normaliseRoutePath(path));

        return staticRouteMatch !== null && resolveCompiledRouteRecord(staticRouteMatch.bucket, method) !== null;
    }

    /**
     * Every route the server will answer, the fallback route included,
     * each with the middleware that runs for it: the global middleware
     * and the route's own built stack, without what the route removed.
     * The server asks this as it starts, for the checks other modules
     * make of how the routes use them. Available only after
     * {@link compile}, which is what builds each route's stack.
     */
    public servedRoutes(middlewareGlobalRegistry: MiddlewareGlobalRegistry): readonly ServedRoute[]
    {
        if (this.compiled === false)
        {
            throw new Error("Cannot list the served routes before the router has been compiled.");
        }

        return this.definitionsToCompile().map((routeDefinition): ServedRoute =>
        {
            return {
                method: routeDefinition.method,
                path: routeDefinition.path,
                middleware: this.middlewareThatRunsFor(routeDefinition, middlewareGlobalRegistry),
            };
        });
    }

    /**
     * What identifies each middleware that runs for one route: the
     * global middleware and the route's own built stack, without what
     * the route removed. The kernel asks this for the route a request
     * matched, and {@link servedRoutes} for every route as the server
     * starts, so both read one list.
     */
    public middlewareThatRunsFor(
        routeDefinition: RouteDefinition,
        middlewareGlobalRegistry: MiddlewareGlobalRegistry
    ): readonly MiddlewareIdentity[]
    {
        const globalMiddlewareStack = this.middlewareStackBuilder.buildGlobalMiddlewareStack(
            middlewareGlobalRegistry,
            routeDefinition.metadata.middleware.excluded.map(asResolvedMiddlewareIdentity)
        );
        const routeMiddlewareStack = this.middlewareStackBuilder.buildRouteMiddlewareStack(routeDefinition);

        return [...globalMiddlewareStack, ...routeMiddlewareStack].map(resolveMiddlewareIdentity);
    }

    /**
     * How many routes are registered. The fallback route is not one of
     * them: it has no path, and answers only where no route did.
     */
    public count(): number
    {
        if (this.compiled)
        {
            return this.compiledRouteCount;
        }

        return this.routeDefinitions.length;
    }

    public resolve(context: Context): RouteResolveResult
    {
        context.request.clearMatchedRoute();
        const routeResolveResult = this.resolveRouteByMethod(context.request.normalisedPath, context.request.method, {
            pathWithQueryString: context.request.normalisedPathWithQueryString,
            shouldRedirectTrailingSlash: context.request.shouldRedirectTrailingSlash,
        });

        if (routeResolveResult.status === "not-found")
        {
            const answeringFallbackRecord = this.findAnsweringFallbackRecord(context);

            // The request keeps no matched route: no route's path matched
            // it, so it has no pattern, no parameters and no name.
            return answeringFallbackRecord === null
                ? routeResolveResult
                : { status: "matched", handle: new MatchedRouteHandle(answeringFallbackRecord, true) };
        }

        if (routeResolveResult.status !== "matched")
        {
            return routeResolveResult;
        }

        const routeParameters = materialiseMatchedRouteParameters(
            routeResolveResult.compiledRouteMatch,
            routeResolveResult.compiledRouteRecord
        );

        const matchedRouteMetadata = routeResolveResult.compiledRouteRecord.definition.metadata;
        const resolvedRouteName = RouteName.merge(matchedRouteMetadata.namePrefix, matchedRouteMetadata.name);

        context.request.setMatchedRoute(
            routeResolveResult.compiledRouteRecord.definition.method,
            routeResolveResult.compiledRouteRecord.definition.path,
            routeParameters,
            resolvedRouteName
        );

        return {
            status: "matched",
            handle: routeResolveResult.handle,
        };
    }

    public resolvePreflightRoute(
        context: Context,
        requestedMethod: HttpMethod
    ): PreflightRouteResolveResult
    {
        const routeResolveResult = this.resolveRouteByMethod(context.request.normalisedPath, requestedMethod, {
            pathWithQueryString: context.request.normalisedPathWithQueryString,
            shouldRedirectTrailingSlash: context.request.shouldRedirectTrailingSlash,
        });

        if (routeResolveResult.status !== "matched")
        {
            return routeResolveResult;
        }

        return {
            status: "matched",
            handle: routeResolveResult.handle,
            allowHeader: routeResolveResult.compiledRouteMatch.bucket.allowHeader,
        };
    }

    public async executeMatchedRoute(
        context: Context,
        handle: MatchedRouteHandle,
        invokeHandler: RouteHandlerInvoker = Router.defaultPlainHandlerInvoker,
        requestScopedInstanceStore?: RequestScopedInstanceStore
    ): Promise<HttpResponse>
    {
        // The invoker default mirrors `dispatch` so the two public methods have
        // symmetric signatures — calling `executeMatchedRoute` without an invoker
        // falls back to plain-function dispatch (controller action references throw
        // with a clear error pointing at HttpKernel). This matters for tests and
        // advanced extension scenarios that want to exercise the middleware +
        // handler pipeline without going through the full resolve step.
        const routeMiddlewareStack = this.middlewareStackBuilder.buildRouteMiddlewareStack(
            handle.definition
        );

        // The runner exists from compile() onwards — reaching this point without one
        // means a route was executed on an uncompiled router, which is a wiring bug
        // that must fail loud rather than dispatch without middleware.
        if (this.middlewareRunner === null)
        {
            throw new Error(
                "Router cannot execute a route before compile() — the framework compiles the router " +
                "during boot (SystemKernel), before any request is dispatched."
            );
        }

        // The middleware runner returns the HttpResponse produced at the end of the
        // chain (either the handler's own response or a short-circuit response from
        // upstream middleware), so we can surface it directly to the caller. The
        // caller's per-request store rides along so route-level middleware shares
        // the request's instances exactly as the global stack does.
        return await this.middlewareRunner.run(context, routeMiddlewareStack, async () => {
            return await invokeHandler(handle.definition.handler, context);
        }, requestScopedInstanceStore);
    }

    public async dispatch(
        context: Context,
        invokeHandler: RouteHandlerInvoker = Router.defaultPlainHandlerInvoker
    ): Promise<RouteDispatchResult>
    {
        const routeResolutionResult = this.resolve(context);

        // If the route did not match (not found, redirect, or method not allowed),
        // return the resolution outcome directly without executing any handlers.
        if (routeResolutionResult.status !== "matched")
        {
            return routeResolutionResult;
        }

        await this.executeMatchedRoute(context, routeResolutionResult.handle, invokeHandler);

        return routeMatchedResult;
    }

    /**
     * The largest per-route `.maxBodySize(...)` override across every
     * registered route, or `null` when no route declares one. The HTTP
     * server reads this once at start to raise the `Bun.serve`
     * transport ceiling (`maxRequestBodySize`) above the global
     * `http.maxBodySize` when a route legitimately accepts more — the
     * kernel still enforces each route's own effective limit. The
     * fallback route is not read: it answers `GET` and `HEAD` only.
     */
    public maxConfiguredRouteBodySize(): number | null
    {
        let largestMaxBytes: number | null = null;

        for (const routeDefinition of this.routeDefinitions)
        {
            const routeMaxBytes = routeDefinition.metadata.bodyLimit.maxBytes;

            if (routeMaxBytes !== null && (largestMaxBytes === null || routeMaxBytes > largestMaxBytes))
            {
                largestMaxBytes = routeMaxBytes;
            }
        }

        return largestMaxBytes;
    }

    private registerRootRoute(
        method: HttpMethod,
        path: string,
        handler: RouteHandler
    ): RouteDefinitionBuilder
    {
        // Mutable backing the route builder pushes to via `.produces()`; the
        // metadata exposes the same array as `readonly string[]`, frozen at
        // compile time.
        const produces: string[] = [];
        const routeDefinitionMetadata = createRootRouteDefinitionMetadata(produces);

        this.registerRouteDefinition(method, path, handler, routeDefinitionMetadata);

        return new RouteDefinitionBuilder({
            middleware: routeDefinitionMetadata.middleware,
            inputTransforms: routeDefinitionMetadata.inputTransforms,
            cors: routeDefinitionMetadata.cors,
            securityHeaders: routeDefinitionMetadata.securityHeaders,
            produces: produces,
            bodyLimit: routeDefinitionMetadata.bodyLimit,
            mutationGuard: this.ensureRoutesAreMutable.bind(this),
            assignRouteName: (routeName) => { routeDefinitionMetadata.name = routeName; },
            enableEncodedSlashes: () => { routeDefinitionMetadata.allowEncodedSlashes = true; },
        });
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

        this.assertHandlerIsValid(handler, method, path);

        const routeDefinition: RouteDefinition = Object.freeze({
            method: method,
            path: normaliseRoutePath(path),
            handler: handler as RouteHandler,
            metadata: metadata,
        });

        this.routeDefinitions.push(routeDefinition);
    }

    /**
     * Called only by the root group's registrar, and so by every group
     * under it, after that registrar's mutation guard
     * (`ensureRoutesAreMutable()`) has refused a registration made after
     * `compile()`.
     */
    private registerFallbackRouteDefinition(handler: RouteHandler, metadata: RouteDefinitionMetadata): void
    {
        if (this.fallbackRouteDefinition !== null)
        {
            throw new DuplicateFallbackRouteError();
        }

        this.assertHandlerIsValid(handler, HttpMethod.GET, Router.FALLBACK_ROUTE_LABEL);

        this.fallbackRouteDefinition = Object.freeze({
            method: HttpMethod.GET,
            path: Router.FALLBACK_ROUTE_LABEL,
            handler: handler,
            metadata: metadata,
        });
    }

    /**
     * The fallback route's record when it answers a request no route
     * matched, or `null` when it does not: the application registered
     * none, or the request is not a `GET` or a `HEAD` that asks for an
     * HTML page.
     */
    private findAnsweringFallbackRecord(context: Context): CompiledRouteRecord | null
    {
        const isPageRequest = (context.request.isGet() || context.request.isHead()) && context.request.wantsHtml();

        return isPageRequest ? this.fallbackRouteRecord : null;
    }

    /** Every definition whose middleware is expanded and frozen at compile: the routes, then the fallback. */
    private definitionsToCompile(): readonly RouteDefinition[]
    {
        return this.fallbackRouteDefinition === null
            ? this.routeDefinitions
            : [...this.routeDefinitions, this.fallbackRouteDefinition];
    }

    private assertHandlerIsValid(handler: RouteHandler, method: HttpMethod, path: string): void
    {
        // A null or undefined handler almost always means a controller action reference
        // resolved to undefined — typically a typo like `CalendarController.indx` where
        // the method does not exist on the controller. Fail fast at registration rather
        // than deferring the error to request dispatch.
        if (handler === undefined || handler === null)
        {
            throw new Error(
                `Route handler for ${method} ${path} is ${handler === null ? "null" : "undefined"}. ` +
                `This usually means a controller action reference is invalid — check for a typo or a missing method on the controller.`
            );
        }

        if (typeof handler !== "function" && !isControllerActionReference(handler))
        {
            throw new Error(
                `Route handler for ${method} ${path} must be a function or a bound controller action reference.`
            );
        }
    }

    private expandAllRouteDefinitions(
        groupRegistry: MiddlewareGroupRegistry,
        aliasRegistry: MiddlewareAliasRegistry
    ): void
    {
        for (const routeDefinition of this.definitionsToCompile())
        {
            const routeContext = `${routeDefinition.method} ${routeDefinition.path}`;
            const middleware = routeDefinition.metadata.middleware;

            const expandedBefore = this.expandMiddlewareReferences(
                middleware.before,
                groupRegistry,
                aliasRegistry,
                routeContext,
                new Set()
            );

            const expandedAfter = this.expandMiddlewareReferences(
                middleware.after,
                groupRegistry,
                aliasRegistry,
                routeContext,
                new Set()
            );

            const expandedExcluded = this.expandExcludedReferences(
                middleware.excluded,
                groupRegistry,
                aliasRegistry,
                routeContext
            );

            // Clear and refill the mutable arrays before they are frozen.
            middleware.before.length = 0;
            middleware.before.push(...expandedBefore);
            middleware.after.length = 0;
            middleware.after.push(...expandedAfter);
            middleware.excluded.length = 0;
            middleware.excluded.push(...expandedExcluded);
        }
    }

    private expandMiddlewareReferences(
        references: MiddlewareRouteReference[],
        groupRegistry: MiddlewareGroupRegistry,
        aliasRegistry: MiddlewareAliasRegistry,
        routeContext: string,
        visitedGroups: Set<string>
    ): MiddlewareReference[]
    {
        const result: MiddlewareReference[] = [];

        for (const reference of references)
        {
            if (typeof reference !== 'string')
            {
                result.push(reference as MiddlewareReference);
                continue;
            }

            const key = reference as string;

            if (groupRegistry.has(key))
            {
                if (visitedGroups.has(key))
                {
                    const chain = [...visitedGroups, key].join(' → ');
                    throw new Error(
                        `Circular middleware group reference detected: ${chain} ` +
                        `(route: ${routeContext}).`
                    );
                }

                const groupDefinition = groupRegistry.get(key)!;
                const newVisited = new Set(visitedGroups);
                newVisited.add(key);

                result.push(
                    ...this.expandMiddlewareReferences(
                        groupDefinition,
                        groupRegistry,
                        aliasRegistry,
                        routeContext,
                        newVisited
                    )
                );
            }
            else if (aliasRegistry.has(key))
            {
                result.push(aliasRegistry.get(key)!);
            }
            else
            {
                throw new Error(
                    `Unknown middleware group or alias "${key}" referenced in route ${routeContext}. ` +
                    `Ensure it is registered in a module's middleware() hook before routes are booted.`
                );
            }
        }

        return result;
    }

    private expandExcludedReferences(
        excluded: Array<MiddlewareIdentity | MiddlewareGroupKey | MiddlewareAliasKey>,
        groupRegistry: MiddlewareGroupRegistry,
        aliasRegistry: MiddlewareAliasRegistry,
        routeContext: string
    ): MiddlewareIdentity[]
    {
        const result: MiddlewareIdentity[] = [];

        for (const entry of excluded)
        {
            if (typeof entry !== 'string')
            {
                result.push(entry as MiddlewareIdentity);
                continue;
            }

            const key = entry as string;

            if (groupRegistry.has(key))
            {
                const expanded = this.expandMiddlewareReferences(
                    groupRegistry.get(key)!,
                    groupRegistry,
                    aliasRegistry,
                    routeContext,
                    new Set([key])
                );

                result.push(...expanded.map(resolveMiddlewareIdentity));
            }
            else if (aliasRegistry.has(key))
            {
                result.push(resolveMiddlewareIdentity(aliasRegistry.get(key)!));
            }
            else
            {
                throw new Error(
                    `Unknown middleware group or alias "${key}" in withoutMiddleware() for route ${routeContext}. ` +
                    `Ensure it is registered in a module's middleware() hook before routes are booted.`
                );
            }
        }

        return result;
    }

    private freezeRouteDefinitions(): void
    {
        for (const routeDefinition of this.definitionsToCompile())
        {
            Object.freeze(routeDefinition.metadata.middleware.before);
            Object.freeze(routeDefinition.metadata.middleware.after);
            Object.freeze(routeDefinition.metadata.middleware.excluded);
            Object.freeze(routeDefinition.metadata.middleware);
            Object.freeze(routeDefinition.metadata.inputTransforms.excluded);
            Object.freeze(routeDefinition.metadata.inputTransforms);
            Object.freeze(routeDefinition.metadata.cors);
            Object.freeze(routeDefinition.metadata.securityHeaders);
            Object.freeze(routeDefinition.metadata.produces);
            Object.freeze(routeDefinition.metadata.bodyLimit);
            Object.freeze(routeDefinition.metadata);
        }
    }

    private ensureRoutesAreMutable(): void
    {
        if (this.compiled)
        {
            throw new Error("Cannot modify routes after the router has been compiled.");
        }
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

    private resolveRouteByMethod(
        path: string,
        method: HttpMethod,
        options: {
            pathWithQueryString: string;
            shouldRedirectTrailingSlash: boolean;
        }
    ): ResolvedRouteMethod
    {
        const compiledRouteMatch = this.findCompiledRouteMatch(path);

        if (compiledRouteMatch === null)
        {
            return routeNotFoundResult;
        }

        if (options.shouldRedirectTrailingSlash)
        {
            // The matcher never matches a path that starts with an empty
            // segment, so this path cannot start with `//`. It still goes
            // through SameOriginPath, as every other redirect the framework
            // builds does, so no later change can make it another site's address.
            return {
                status: "redirect",
                location: SameOriginPath.coerce(options.pathWithQueryString),
                statusCode: HttpStatus.PERMANENT_REDIRECT,
            };
        }

        const compiledRouteRecord = resolveCompiledRouteRecord(compiledRouteMatch.bucket, method);

        if (compiledRouteRecord === null)
        {
            return {
                status: "method-not-allowed",
                allowHeader: compiledRouteMatch.bucket.allowHeader,
            };
        }

        return {
            status: "matched",
            handle: new MatchedRouteHandle(compiledRouteRecord, false),
            compiledRouteMatch: compiledRouteMatch,
            compiledRouteRecord: compiledRouteRecord,
        };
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
