import type { Context } from "@voltis/modules/Http/Context";
import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { MiddlewareResolver } from "@voltis/modules/Http/Middleware/MiddlewareResolver";
import { MiddlewareRunner } from "@voltis/modules/Http/Middleware/MiddlewareRunner";
import { MiddlewareStackBuilder } from "@voltis/modules/Http/Middleware/MiddlewareStackBuilder";
import { createInheritedRouteCorsDefinition } from "@voltis/modules/Http/Cors/Types/RouteCors";
import { DynamicRouteMatcher } from "@voltis/modules/Http/Routing/Dynamic/DynamicRouteMatcher";
import type { CompiledRouteMatch } from "@voltis/modules/Http/Routing/Internal/CompiledRouteMatch";
import { materialiseMatchedRouteParameters } from "@voltis/modules/Http/Routing/Internal/CompiledRouteMatch";
import { resolveCompiledRouteRecord } from "@voltis/modules/Http/Routing/Internal/CompiledRouteBucket";
import type { CompiledRouteRecord } from "@voltis/modules/Http/Routing/Internal/CompiledRouteRecord";
import { MatchedRouteHandle } from "@voltis/modules/Http/Routing/Internal/MatchedRouteHandle";
import { RouteDefinitionBuilder } from "@voltis/modules/Http/Routing/RouteDefinitionBuilder";
import { normaliseRoutePath } from "@voltis/modules/Http/Routing/RoutePath";
import { RouteCompiler } from "@voltis/modules/Http/Routing/RouteCompiler";
import { RouteGroupRegistrar } from "@voltis/modules/Http/Routing/RouteGroupRegistrar";
import { RegexRouteMatcher } from "@voltis/modules/Http/Routing/RegexRouteMatcher";
import { StaticRouteTable } from "@voltis/modules/Http/Routing/StaticRouteTable";
import { isControllerActionReference } from "@voltis/modules/Http/Controllers/ControllerActionReference";
import type { RouteDefinition } from "@voltis/modules/Http/Routing/Types/RouteDefinition";
import type { RouteDefinitionMetadata } from "@voltis/modules/Http/Routing/Types/RouteDefinition";
import type { RouteGroupOptions } from "@voltis/modules/Http/Routing/Types/RouteGroupOptions";
import type { RouteHandler, RoutePlainHandler } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { createEmptyRouteMiddlewareDefinition } from "@voltis/modules/Http/Routing/Types/RouteMiddleware";
import type { InferRoutePathParams, JoinRoutePaths } from "@voltis/modules/Http/Routing/Types/RoutePathParams";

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

function createRootRouteDefinitionMetadata(): RouteDefinitionMetadata
{
    return {
        namePrefix: null,
        domain: null,
        subdomain: null,
        middleware: createEmptyRouteMiddlewareDefinition(),
        cors: createInheritedRouteCorsDefinition(),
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
    private static readonly defaultPlainHandlerInvoker: RouteHandlerInvoker = async (handler, context) => {

        if (isControllerActionReference(handler))
        {
            throw new Error(
                "Router.dispatch() cannot dispatch a controller action reference without an explicit RouteHandlerInvoker. " +
                "HttpKernel provides one during normal request handling — tests that need controller dispatch should pass one explicitly."
            );
        }

        const response = await (handler as RoutePlainHandler)(context);

        // A handler has two valid shapes: return an HttpResponse (recommended) or
        // return void (when the handler genuinely has no response body to produce).
        // When void is returned the framework synthesises a fresh empty HttpResponse
        // — `context.response` mutations are intentionally NOT used as a fallback,
        // so the "mutate context.response and forget to return" anti-pattern drops
        // its mutations visibly instead of silently shipping an empty response with
        // the user's payload missing. See RoutePlainHandler for the full contract.
        if (response === undefined)
        {
            return new HttpResponse();
        }

        if (!(response instanceof HttpResponse))
        {
            throw new Error(
                `Route handler must either return an HttpResponse (e.g. \`return context.response.json(...)\`) or return nothing. ` +
                `Received '${typeof response}' instead.`
            );
        }

        return response;
    };

    private readonly routeDefinitions: RouteDefinition[] = [];
    private readonly routeGroupRegistrar: RouteGroupRegistrar<"">;
    private readonly middlewareRunner: MiddlewareRunner;
    private readonly middlewareStackBuilder: MiddlewareStackBuilder;
    private staticRouteTable: StaticRouteTable | null = null;
    private dynamicRouteMatcher: DynamicRouteMatcher | null = null;
    private regexRouteMatcher: RegexRouteMatcher | null = null;
    private compiledRouteCount: number = 0;
    private compiled: boolean = false;

    public constructor()
    {
        this.routeGroupRegistrar = RouteGroupRegistrar.createRoot(
            this.registerRouteDefinition.bind(this),
            this.ensureRoutesAreMutable.bind(this)
        );
        this.middlewareRunner = new MiddlewareRunner(new MiddlewareResolver());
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

        this.freezeRouteDefinitions();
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

    public resolve(context: Context): RouteResolveResult
    {
        context.request.clearMatchedRoute();
        const routeResolveResult = this.resolveRouteByMethod(context.request.normalisedPath, context.request.method, {
            pathWithQueryString: context.request.normalisedPathWithQueryString,
            shouldRedirectTrailingSlash: context.request.shouldRedirectTrailingSlash,
        });

        if (routeResolveResult.status !== "matched")
        {
            return routeResolveResult;
        }

        const routeParameters = materialiseMatchedRouteParameters(
            routeResolveResult.compiledRouteMatch,
            routeResolveResult.compiledRouteRecord
        );

        context.request.setMatchedRoute(
            routeResolveResult.compiledRouteRecord.definition.method,
            routeResolveResult.compiledRouteRecord.definition.path,
            routeParameters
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
        invokeHandler: RouteHandlerInvoker = Router.defaultPlainHandlerInvoker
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

        // The middleware runner returns the HttpResponse produced at the end of the
        // chain (either the handler's own response or a short-circuit response from
        // upstream middleware), so we can surface it directly to the caller.
        return await this.middlewareRunner.run(context, routeMiddlewareStack, async () => {
            return await invokeHandler(handle.definition.handler, context);
        });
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

    private registerRootRoute(
        method: HttpMethod,
        path: string,
        handler: RouteHandler
    ): RouteDefinitionBuilder
    {
        const routeDefinitionMetadata = createRootRouteDefinitionMetadata();

        this.registerRouteDefinition(method, path, handler, routeDefinitionMetadata);

        return new RouteDefinitionBuilder(
            routeDefinitionMetadata.middleware,
            routeDefinitionMetadata.cors,
            this.ensureRoutesAreMutable.bind(this)
        );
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
            name: null,
            metadata: metadata,
        });

        this.routeDefinitions.push(routeDefinition);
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

    private freezeRouteDefinitions(): void
    {
        for (const routeDefinition of this.routeDefinitions)
        {
            Object.freeze(routeDefinition.metadata.middleware.before);
            Object.freeze(routeDefinition.metadata.middleware.after);
            Object.freeze(routeDefinition.metadata.middleware.excluded);
            Object.freeze(routeDefinition.metadata.middleware);
            Object.freeze(routeDefinition.metadata.cors);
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
            return {
                status: "redirect",
                location: options.pathWithQueryString,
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
            handle: new MatchedRouteHandle(compiledRouteRecord),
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
