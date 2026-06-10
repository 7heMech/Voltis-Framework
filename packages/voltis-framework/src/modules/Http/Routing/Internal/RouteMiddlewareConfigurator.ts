import {
    resolveMiddlewareIdentity,
    type MiddlewareReference,
} from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";
import { CorsConfigurationNormaliser } from "@voltis/modules/Http/Cors/CorsConfigurationNormaliser";
import { RouteCorsMode, type RouteCorsDefinition } from "@voltis/modules/Http/Cors/Types/RouteCors";
import type { CorsConfig } from "@voltis/modules/Http/Cors/Types/CorsConfig";
import { InvalidBodySizeLimitError } from "@voltis/modules/Http/Config/InvalidBodySizeLimitError";
import { ByteSize } from "@voltis/modules/Http/Support/ByteSize";
import type { RouteBodyLimit } from "@voltis/modules/Http/Routing/Types/RouteBodyLimit";
import type { RouteMiddlewareDefinition } from "@voltis/modules/Http/Routing/Types/RouteMiddleware";
import { isRouteMiddlewareKey } from "@voltis/modules/Http/Routing/Types/RouteMiddleware";
import type { MiddlewareRouteReference } from "@voltis/modules/Http/Middleware/Types/MiddlewareRouteReference";

// A guard callback injected by the router to block mutations after route compilation.
export type RouteMutationGuard = () => void;

const corsConfigurationNormaliser = new CorsConfigurationNormaliser();

export abstract class RouteMiddlewareConfigurator
{
    protected readonly routeMiddlewareDefinition: RouteMiddlewareDefinition;
    protected readonly routeCorsDefinition: RouteCorsDefinition;
    protected readonly routeProduces: string[];
    protected readonly routeBodyLimit: RouteBodyLimit;
    protected readonly routeMutationGuard: RouteMutationGuard;

    protected constructor(
        routeMiddlewareDefinition: RouteMiddlewareDefinition,
        routeCorsDefinition: RouteCorsDefinition,
        routeProduces: string[],
        routeBodyLimit: RouteBodyLimit,
        routeMutationGuard: RouteMutationGuard
    )
    {
        this.routeMiddlewareDefinition = routeMiddlewareDefinition;
        this.routeCorsDefinition = routeCorsDefinition;
        this.routeProduces = routeProduces;
        this.routeBodyLimit = routeBodyLimit;
        this.routeMutationGuard = routeMutationGuard;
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
}
