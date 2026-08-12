import {
    resolveMiddlewareIdentity,
    type MiddlewareReference,
} from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";
import { CorsConfigurationNormaliser } from "@voltis/modules/Http/Cors/CorsConfigurationNormaliser";
import { RouteCorsMode } from "@voltis/modules/Http/Cors/Enums/RouteCorsMode";
import type { RouteCorsDefinition } from "@voltis/modules/Http/Cors/Types/RouteCors";
import { RouteSecurityHeadersMode } from "@voltis/modules/Http/SecurityHeaders/Enums/RouteSecurityHeadersMode";
import type { RouteSecurityHeadersDefinition } from "@voltis/modules/Http/SecurityHeaders/Types/RouteSecurityHeaders";
import type { CorsConfig } from "@voltis/modules/Http/Cors/Types/CorsConfig";
import { InvalidBodySizeLimitError } from "@voltis/modules/Http/Config/InvalidBodySizeLimitError";
import { ByteSize } from "@voltis/modules/Utilities/ByteSize/ByteSize";
import type { RouteBodyLimit } from "@voltis/modules/Http/Routing/Types/RouteBodyLimit";
import type { RouteMiddlewareDefinition } from "@voltis/modules/Http/Routing/Types/RouteMiddleware";
import { isRouteMiddlewareKey } from "@voltis/modules/Http/Routing/Helpers/isRouteMiddlewareKey";
import type { RouteInputTransformsDefinition } from "@voltis/modules/Http/Routing/Types/RouteInputTransforms";
import type { InputTransformReference } from "@voltis/modules/Http/Inputs/Transforms/InputTransform";
import type { MiddlewareRouteReference } from "@voltis/modules/Http/Middleware/Types/MiddlewareRouteReference";

// A guard callback injected by the router to block mutations after route compilation.
export type RouteMutationGuard = () => void;

/**
 * The mutable metadata handles a route configurator operates on, passed as
 * one options object so every slot is self-naming at the construction site.
 * Positional passing was retired deliberately: five of the slots are
 * interchangeable-looking holder objects, and the compiler cannot catch a
 * transposition of two same-shaped callbacks — a named field can never be
 * handed the wrong neighbour silently.
 */
export type RouteMiddlewareConfiguratorOptions = {
    readonly middleware: RouteMiddlewareDefinition;
    readonly inputTransforms: RouteInputTransformsDefinition;
    readonly cors: RouteCorsDefinition;
    readonly securityHeaders: RouteSecurityHeadersDefinition;
    readonly produces: string[];
    readonly bodyLimit: RouteBodyLimit;
    readonly mutationGuard: RouteMutationGuard;
};

const corsConfigurationNormaliser = new CorsConfigurationNormaliser();

export abstract class RouteMiddlewareConfigurator
{
    protected readonly routeMiddlewareDefinition: RouteMiddlewareDefinition;
    protected readonly routeInputTransformsDefinition: RouteInputTransformsDefinition;
    protected readonly routeCorsDefinition: RouteCorsDefinition;
    protected readonly routeSecurityHeadersDefinition: RouteSecurityHeadersDefinition;
    protected readonly routeProduces: string[];
    protected readonly routeBodyLimit: RouteBodyLimit;
    protected readonly routeMutationGuard: RouteMutationGuard;

    protected constructor(options: RouteMiddlewareConfiguratorOptions)
    {
        this.routeMiddlewareDefinition = options.middleware;
        this.routeInputTransformsDefinition = options.inputTransforms;
        this.routeCorsDefinition = options.cors;
        this.routeSecurityHeadersDefinition = options.securityHeaders;
        this.routeProduces = options.produces;
        this.routeBodyLimit = options.bodyLimit;
        this.routeMutationGuard = options.mutationGuard;
    }

    public middleware(...middlewareReferences: MiddlewareRouteReference[]): this
    {
        this.routeMutationGuard();
        this.routeMiddlewareDefinition.before.push(...middlewareReferences);
        return this;
    }

    /**
     * Declare the media types this route (or group) can produce. The kernel
     * gates incoming requests against this list: a request whose `Accept`
     * header matches none of them is rejected with 406 Not Acceptable before
     * the handler runs. Declaring none (the default) leaves the gate off.
     *
     *     router.get("/users", UserController.index).produces(MediaType.Json);
     */
    public produces(...mediaTypes: string[]): this
    {
        this.routeMutationGuard();
        this.routeProduces.push(...mediaTypes);
        return this;
    }

    /**
     * Override the request-body size limit for this route (or group),
     * in bytes. Without an override the global `http.maxBodySize`
     * applies. The override may be stricter or larger than the global —
     * a larger one raises the `Bun.serve` transport ceiling at boot, so
     * generous upload routes work without loosening any other route's
     * limit. Oversized bodies are rejected with 413 Payload Too Large
     * before middleware, handlers, or validation run.
     *
     *     router.post("/import", ImportController.store).maxBodySize(ByteSize.mebibytes(64));
     */
    public maxBodySize(maxBytes: number): this
    {
        this.routeMutationGuard();

        if (ByteSize.isPositiveByteCount(maxBytes) === false)
        {
            throw new InvalidBodySizeLimitError("The .maxBodySize(...) route override", maxBytes);
        }

        this.routeBodyLimit.maxBytes = maxBytes;
        return this;
    }

    public afterMiddleware(...middlewareReferences: MiddlewareRouteReference[]): this
    {
        this.routeMutationGuard();
        this.routeMiddlewareDefinition.after.push(...middlewareReferences);
        return this;
    }

    public withoutMiddleware(...middlewareReferences: MiddlewareRouteReference[]): this
    {
        this.routeMutationGuard();

        for (const reference of middlewareReferences)
        {
            if (isRouteMiddlewareKey(reference))
            {
                // Group and alias keys are stored as-is and expanded during Router.compile().
                this.routeMiddlewareDefinition.excluded.push(reference);
            }
            else
            {
                this.routeMiddlewareDefinition.excluded.push(
                    resolveMiddlewareIdentity(reference as MiddlewareReference)
                );
            }
        }

        return this;
    }

    /**
     * Exclude one or more global input transforms from this route (or group).
     * The transforms still run for every other route — only this route's parsed
     * input skips them. The opposite of `.withoutMiddleware(...)` but at the
     * parse layer: where middleware is request/response behaviour, a transform
     * reshapes parsed input one lifecycle phase earlier.
     *
     * Identity is the class reference itself — pass the built-in (or userland)
     * transform CLASS, exactly as it appears on the kernel's `inputTransforms`
     * list. No string keys, aliases, or instances: a transform reference is
     * always a class, so exclusion is a direct reference match with no
     * compile-time expansion (unlike `withoutMiddleware`, which also resolves
     * groups, aliases, and bound instances).
     *
     *     router.post("/raw", RawController.store).withoutInputTransform(ConvertEmptyStringsToNull);
     */
    public withoutInputTransform(...transformReferences: InputTransformReference[]): this
    {
        this.routeMutationGuard();
        this.routeInputTransformsDefinition.excluded.push(...transformReferences);
        return this;
    }

    public cors(corsConfig: CorsConfig): this
    {
        this.routeMutationGuard();
        this.routeCorsDefinition.mode = RouteCorsMode.CONFIGURED;
        this.routeCorsDefinition.config = corsConfigurationNormaliser.normalise(corsConfig);
        return this;
    }

    public withoutCors(): this
    {
        this.routeMutationGuard();
        this.routeCorsDefinition.mode = RouteCorsMode.DISABLED;
        this.routeCorsDefinition.config = null;
        return this;
    }

    /**
     * Opt this route out of the framework's default security response
     * headers (`X-Content-Type-Options`, `X-Frame-Options`,
     * `Referrer-Policy`, `X-XSS-Protection`, HSTS, and any configured CSP /
     * Permissions-Policy). The opt-out covers every response the route
     * produces — error renders included. To change a single header's VALUE
     * instead, set it on the response: the framework stamps set-if-absent,
     * so a handler-written header always wins.
     *
     * The opt-out is per-route only: `RouteGroupRegistrar` overrides this
     * method to throw, because a group snapshots its state into each route
     * at registration and a group-level call would silently depend on
     * statement order.
     *
     *     router.get("/embed", EmbedController.show).withoutSecurityHeaders();
     */
    public withoutSecurityHeaders(): this
    {
        this.routeMutationGuard();
        this.routeSecurityHeadersDefinition.mode = RouteSecurityHeadersMode.DISABLED;
        return this;
    }
}
