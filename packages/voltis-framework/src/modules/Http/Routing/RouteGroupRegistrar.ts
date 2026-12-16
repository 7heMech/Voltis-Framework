import { HttpMethod } from "#voltis/modules/Http/Enums/HttpMethod";
import {
    RouteMiddlewareConfigurator,
    type RouteMutationGuard,
} from "#voltis/modules/Http/Routing/Internal/RouteMiddlewareConfigurator";
import { joinRoutePaths } from "#voltis/modules/Http/Routing/RoutePath";
import { RouteName } from "#voltis/modules/Http/Routing/RouteName";
import { FallbackRouteScope } from "#voltis/modules/Http/Routing/Enums/FallbackRouteScope";
import { ScopedFallbackRouteError } from "#voltis/modules/Http/Routing/Errors/ScopedFallbackRouteError";
import { RouteDefinitionBuilder } from "#voltis/modules/Http/Routing/RouteDefinitionBuilder";
import { cloneRouteCorsDefinition } from "#voltis/modules/Http/Cors/Helpers/cloneRouteCorsDefinition";
import { createInheritedRouteCorsDefinition } from "#voltis/modules/Http/Cors/Helpers/createInheritedRouteCorsDefinition";
import { cloneRouteSecurityHeadersDefinition } from "#voltis/modules/Http/SecurityHeaders/Helpers/cloneRouteSecurityHeadersDefinition";
import { createInheritedRouteSecurityHeadersDefinition } from "#voltis/modules/Http/SecurityHeaders/Helpers/createInheritedRouteSecurityHeadersDefinition";
import { GroupSecurityHeadersOptOutError } from "#voltis/modules/Http/SecurityHeaders/Errors/GroupSecurityHeadersOptOutError";
import { InvalidBodySizeLimitError } from "#voltis/modules/Http/Config/InvalidBodySizeLimitError";
import { ByteSize } from "#voltis/modules/Utilities/ByteSize/ByteSize";
import { cloneRouteBodyLimit } from "#voltis/modules/Http/Routing/Helpers/cloneRouteBodyLimit";
import { createInheritedRouteBodyLimit } from "#voltis/modules/Http/Routing/Helpers/createInheritedRouteBodyLimit";
import type { RouteBodyLimit } from "#voltis/modules/Http/Routing/Types/RouteBodyLimit";
import type { RouteDefinitionMetadata } from "#voltis/modules/Http/Routing/Types/RouteDefinition";
import type { RouteGroupOptions } from "#voltis/modules/Http/Routing/Types/RouteGroupOptions";
import { cloneRouteMiddlewareDefinition } from "#voltis/modules/Http/Routing/Helpers/cloneRouteMiddlewareDefinition";
import { createEmptyRouteMiddlewareDefinition } from "#voltis/modules/Http/Routing/Helpers/createEmptyRouteMiddlewareDefinition";
import { cloneRouteInputTransformsDefinition } from "#voltis/modules/Http/Routing/Helpers/cloneRouteInputTransformsDefinition";
import { createEmptyRouteInputTransformsDefinition } from "#voltis/modules/Http/Routing/Helpers/createEmptyRouteInputTransformsDefinition";
import {
    type InferRoutePathParams,
    type JoinRoutePaths,
} from "#voltis/modules/Http/Routing/Types/RoutePathParams";
import type { RouteHandler } from "#voltis/modules/Http/Routing/Types/RouteHandler";

type RouteDefinitionRegistrar = (
    method: HttpMethod,
    path: string,
    handler: RouteHandler,
    metadata: RouteDefinitionMetadata
) => void;

/**
 * Hands the router an application's fallback route: its handler, and
 * the metadata of the group it was registered in.
 */
type FallbackRouteRegistrar = (handler: RouteHandler, metadata: RouteDefinitionMetadata) => void;

type RouteGroupMetadata = RouteDefinitionMetadata & {
    prefix: string;
    // The group-level accumulator is internal plumbing the group builder pushes
    // to (and clones into each per-route metadata), so it stays mutable here,
    // overriding the frozen, consumer-facing `readonly string[]` it inherits
    // from RouteDefinitionMetadata. The frozen read-only view is the per-route
    // metadata produced for each registered route, never this group state.
    produces: string[];
};

export class RouteGroupRegistrar<ResolvedPrefix extends string = ""> extends RouteMiddlewareConfigurator
{
    private readonly routeDefinitionRegistrar: RouteDefinitionRegistrar;
    private readonly fallbackRouteRegistrar: FallbackRouteRegistrar;
    private readonly metadata: RouteGroupMetadata;

    public constructor(
        routeDefinitionRegistrar: RouteDefinitionRegistrar,
        routeMutationGuard: RouteMutationGuard,
        metadata: RouteGroupMetadata,
        fallbackRouteRegistrar: FallbackRouteRegistrar
    )
    {
        super({
            middleware: metadata.middleware,
            inputTransforms: metadata.inputTransforms,
            cors: metadata.cors,
            securityHeaders: metadata.securityHeaders,
            produces: metadata.produces,
            bodyLimit: metadata.bodyLimit,
            mutationGuard: routeMutationGuard,
        });
        this.routeDefinitionRegistrar = routeDefinitionRegistrar;
        this.fallbackRouteRegistrar = fallbackRouteRegistrar;
        this.metadata = metadata;
    }

    /**
     * The root group of a router. A registrar built with no
     * `fallbackRouteRegistrar` has no router to hold a fallback route,
     * so its `fallback()` throws.
     */
    public static createRoot(
        routeDefinitionRegistrar: RouteDefinitionRegistrar,
        routeMutationGuard: RouteMutationGuard = () => undefined,
        fallbackRouteRegistrar: FallbackRouteRegistrar = RouteGroupRegistrar.refuseFallbackRoute
    ): RouteGroupRegistrar<"">
    {
        return new RouteGroupRegistrar(routeDefinitionRegistrar, routeMutationGuard, {
            prefix: "/",
            namePrefix: null,
            name: null,
            domain: null,
            subdomain: null,
            middleware: createEmptyRouteMiddlewareDefinition(),
            inputTransforms: createEmptyRouteInputTransformsDefinition(),
            cors: createInheritedRouteCorsDefinition(),
            securityHeaders: createInheritedRouteSecurityHeadersDefinition(),
            produces: [],
            bodyLimit: createInheritedRouteBodyLimit(),
            allowEncodedSlashes: false,
        }, fallbackRouteRegistrar);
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
            childRouteGroupMetadata,
            this.fallbackRouteRegistrar
        );

        // Call the registerRoutes callback with the child route group registrar.
        registerRoutes(childRouteGroupRegistrar);

        return this;
    }

    /**
     * Register the application's fallback route: the handler that
     * answers a `GET` or `HEAD` request for a page (one whose `Accept`
     * header asks for HTML) when no route matched its path. Every other
     * unmatched request is answered with the `404` as before.
     *
     * The fallback runs as a matched route does, with this group's
     * middleware, which is why it is registered in a group: an
     * unmatched request runs no group's middleware, so the group is how
     * an application says which middleware a page with no route gets, a
     * session among it.
     *
     *     router.group({ middleware: [HttpGroup.Web] }, (group) =>
     *     {
     *         group.fallback(AppShellController.notFound);
     *     });
     *
     * The status is the handler's own: a single-page application's
     * shell is returned with `404`, so its own not-found page is shown
     * under the right status.
     *
     * An application has one fallback, and the group may set middleware
     * only: a second fallback throws `DuplicateFallbackRouteError`, and
     * a group with a prefix, a domain or a subdomain throws
     * `ScopedFallbackRouteError`, since the fallback answers at every
     * path.
     */
    public fallback(handler: RouteHandler<Record<string, never>>): void
    {
        this.routeMutationGuard();
        this.assertGroupCanHoldFallbackRoute();

        this.fallbackRouteRegistrar(
            handler as RouteHandler,
            this.createRouteDefinitionMetadata([...this.metadata.produces])
        );
    }

    /**
     * Group-level security-header opt-out is deliberately unsupported. The
     * group snapshots its state into each route at registration (the clone
     * in `createRouteDefinitionMetadata`), so a call here would cover only
     * the routes declared after it — statement position silently deciding a
     * security surface. Fails loud at registration instead: the opt-out
     * lives on the route builder (`group.get(...).withoutSecurityHeaders()`).
     *
     * TODO: group-level opt-out is planned as a `RouteGroupOptions` key —
     * applied at group creation, before any route registers, so no ordering
     * trap exists — alongside the wider per-route security-header overrides.
     */
    public override withoutSecurityHeaders(): never
    {
        throw new GroupSecurityHeadersOptOutError();
    }

    private assertGroupCanHoldFallbackRoute(): void
    {
        if (this.metadata.prefix !== "/")
        {
            throw new ScopedFallbackRouteError(FallbackRouteScope.PREFIX, this.metadata.prefix);
        }

        if (this.metadata.domain !== null)
        {
            throw new ScopedFallbackRouteError(FallbackRouteScope.DOMAIN, this.metadata.domain);
        }

        if (this.metadata.subdomain !== null)
        {
            throw new ScopedFallbackRouteError(FallbackRouteScope.SUBDOMAIN, this.metadata.subdomain);
        }
    }

    private static refuseFallbackRoute(): never
    {
        throw new Error(
            "This route group registrar was created without a router to hold a fallback route. "
            + "Register the fallback through Router.fallback() or a group of a Router."
        );
    }

    private registerGroupedRoute(method: HttpMethod, path: string, handler: RouteHandler): RouteDefinitionBuilder
    {
        const resolvedRoutePath = joinRoutePaths(this.metadata.prefix, path);
        // Mutable backing the route builder pushes to via `.produces()`; the
        // metadata exposes the same array as `readonly string[]`, frozen at
        // compile time. Cloned from the group accumulator so a route's own
        // `.produces()` cannot leak into its siblings (each route owns its array).
        const produces: string[] = [...this.metadata.produces];
        const routeDefinitionMetadata = this.createRouteDefinitionMetadata(produces);

        this.routeDefinitionRegistrar(
            method,
            resolvedRoutePath,
            handler,
            routeDefinitionMetadata
        );

        return new RouteDefinitionBuilder({
            middleware: routeDefinitionMetadata.middleware,
            inputTransforms: routeDefinitionMetadata.inputTransforms,
            cors: routeDefinitionMetadata.cors,
            securityHeaders: routeDefinitionMetadata.securityHeaders,
            produces: produces,
            bodyLimit: routeDefinitionMetadata.bodyLimit,
            mutationGuard: this.routeMutationGuard,
            assignRouteName: (routeName) => { routeDefinitionMetadata.name = routeName; },
            enableEncodedSlashes: () => { routeDefinitionMetadata.allowEncodedSlashes = true; },
        });
    }

    private createRouteDefinitionMetadata(produces: string[]): RouteDefinitionMetadata
    {
        return {
            namePrefix: this.metadata.namePrefix,
            // A route's own name is set per-route via `.name(...)` on its
            // builder; the group only contributes the accumulated `namePrefix`.
            name: null,
            domain: this.metadata.domain,
            subdomain: this.metadata.subdomain,
            middleware: cloneRouteMiddlewareDefinition(this.metadata.middleware),
            // Cloned from the group accumulator so the group's
            // `.withoutInputTransform(...)` exclusions are inherited by every
            // route in the group, while a route's own exclusions cannot leak
            // into its siblings — mirrors the middleware clone above.
            inputTransforms: cloneRouteInputTransformsDefinition(this.metadata.inputTransforms),
            cors: cloneRouteCorsDefinition(this.metadata.cors),
            // Cloned so a route's own `.withoutSecurityHeaders()` cannot
            // leak into its siblings — the cors clone above is the parallel.
            // The group's own holder always stays INHERIT (the group-level
            // opt-out throws); this clone is the inheritance channel the
            // planned `RouteGroupOptions` opt-out will flow through.
            securityHeaders: cloneRouteSecurityHeadersDefinition(this.metadata.securityHeaders),
            produces: produces,
            // Cloned so a route's own `.maxBodySize(...)` cannot leak into
            // its siblings — the produces/cors isolation rule.
            bodyLimit: cloneRouteBodyLimit(this.metadata.bodyLimit),
            // Inherited from the group; a route's own `.allowEncodedSlashes()`
            // flips its copy without touching siblings.
            allowEncodedSlashes: this.metadata.allowEncodedSlashes,
        };
    }

    private createChildRouteGroupMetadata(groupOptions: RouteGroupOptions): RouteGroupMetadata
    {
        const childGroupMiddlewareDefinition = cloneRouteMiddlewareDefinition(this.metadata.middleware);
        // Inherit the parent's input-transform exclusions so a nested group keeps
        // excluding what its parent excluded; the child group (or a route inside)
        // can add more via `.withoutInputTransform(...)`. Cloned so the child's own
        // exclusions never mutate the parent — the middleware clone above is the
        // parallel. There is no group-OPTION equivalent (input transforms have no
        // ADD option to mirror `groupOptions.middleware`), so exclusions flow purely
        // through this clone, exactly like a `.withoutMiddleware(...)` call on a group.

        // Options-level middleware is applied to the child group before any middleware
        // registered inside the callback, preserving the ordering: parent inherited →
        // group options → callback additions → route-level.
        if (groupOptions.middleware && groupOptions.middleware.length > 0)
        {
            childGroupMiddlewareDefinition.before.push(...groupOptions.middleware);
        }

        // A group's `name` prefix is a route name too — reject a malformed one
        // (an empty segment / stray dot, e.g. a trailing-dot `admin.`) here at
        // registration, before it is merged into the accumulated namePrefix.
        if (groupOptions.name !== undefined)
        {
            RouteName.assertValid(groupOptions.name);
        }

        return {
            prefix: joinRoutePaths(this.metadata.prefix, groupOptions.prefix ?? "/"),
            namePrefix: RouteName.merge(this.metadata.namePrefix, groupOptions.name ?? null),
            // Group metadata never carries an own route name — only the
            // accumulated `namePrefix`. Each route sets its own name.
            name: null,
            domain: groupOptions.domain ?? this.metadata.domain,
            subdomain: groupOptions.subdomain ?? this.metadata.subdomain,
            middleware: childGroupMiddlewareDefinition,
            inputTransforms: cloneRouteInputTransformsDefinition(this.metadata.inputTransforms),
            cors: cloneRouteCorsDefinition(this.metadata.cors),
            // Cloned for ownership like every other holder. Always INHERIT
            // today (the group-level opt-out throws); the channel the
            // planned `RouteGroupOptions` opt-out will inherit through.
            securityHeaders: cloneRouteSecurityHeadersDefinition(this.metadata.securityHeaders),
            // Child groups accumulate produced types from the parent, mirroring
            // middleware inheritance.
            produces: [...this.metadata.produces, ...(groupOptions.produces ?? [])],
            bodyLimit: this.createChildRouteBodyLimit(groupOptions),
            // Closest-wins (like `domain`): the group option overrides the
            // inherited value when present; routes inside can still opt in via
            // `.allowEncodedSlashes()`.
            allowEncodedSlashes: groupOptions.allowEncodedSlashes ?? this.metadata.allowEncodedSlashes,
        };
    }

    /**
     * A body limit is a single scalar, so child-group inheritance is
     * closest-wins (like `domain`/`subdomain`), not accumulation: the
     * group option overrides the parent's value when present, and routes
     * inside can still override again via `.maxBodySize(...)`.
     */
    private createChildRouteBodyLimit(groupOptions: RouteGroupOptions): RouteBodyLimit
    {
        const childRouteBodyLimit = cloneRouteBodyLimit(this.metadata.bodyLimit);

        if (groupOptions.maxBodySize !== undefined)
        {
            if (ByteSize.isPositiveByteCount(groupOptions.maxBodySize) === false)
            {
                throw new InvalidBodySizeLimitError(
                    "The group maxBodySize option",
                    groupOptions.maxBodySize
                );
            }

            childRouteBodyLimit.maxBytes = groupOptions.maxBodySize;
        }

        return childRouteBodyLimit;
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
}
