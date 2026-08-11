import {
    RouteMiddlewareConfigurator,
    type RouteMutationGuard,
} from "@voltis/modules/Http/Routing/Internal/RouteMiddlewareConfigurator";
import { RouteName } from "@voltis/modules/Http/Routing/RouteName";
import type { RouteBodyLimit } from "@voltis/modules/Http/Routing/Types/RouteBodyLimit";
import type { RouteCorsDefinition } from "@voltis/modules/Http/Cors/Types/RouteCors";
import type { RouteSecurityHeadersDefinition } from "@voltis/modules/Http/SecurityHeaders/Types/RouteSecurityHeaders";
import type { RouteMiddlewareDefinition } from "@voltis/modules/Http/Routing/Types/RouteMiddleware";
import type { RouteInputTransformsDefinition } from "@voltis/modules/Http/Routing/Types/RouteInputTransforms";

export class RouteDefinitionBuilder extends RouteMiddlewareConfigurator
{
    // Writes the route's own name onto its (still-mutable) metadata. A setter
    // closure rather than a metadata reference keeps the builder's surface to
    // "things to mutate + a guard" — it never gains the ability to touch
    // `namePrefix`, `domain`, etc. it has no business changing.
    private readonly assignRouteName: (routeName: string) => void;
    // Setter closure (like assignRouteName) that flips this route's
    // `allowEncodedSlashes` metadata flag — keeps the builder to "things to
    // mutate + a guard" without handing it the whole metadata object.
    private readonly enableEncodedSlashes: () => void;

    public constructor(
        routeMiddlewareDefinition: RouteMiddlewareDefinition,
        routeInputTransformsDefinition: RouteInputTransformsDefinition,
        routeCorsDefinition: RouteCorsDefinition,
        routeSecurityHeadersDefinition: RouteSecurityHeadersDefinition,
        routeProduces: string[],
        routeBodyLimit: RouteBodyLimit,
        routeMutationGuard: RouteMutationGuard,
        assignRouteName: (routeName: string) => void,
        enableEncodedSlashes: () => void
    )
    {
        super(
            routeMiddlewareDefinition,
            routeInputTransformsDefinition,
            routeCorsDefinition,
            routeSecurityHeadersDefinition,
            routeProduces,
            routeBodyLimit,
            routeMutationGuard
        );
        this.assignRouteName = assignRouteName;
        this.enableEncodedSlashes = enableEncodedSlashes;
    }

    /**
     * Give this route a name for reverse routing and URL generation
     * (`urls.route("users.show", { id })`). Order-independent with the other
     * builder methods; must be called before the router compiles. Inside a
     * named group the group's `name` prefix is prepended, so `.name("show")`
     * under a `name: "users"` group yields `users.show`.
     *
     *     router.get("/users/:id", UserController.show).name("users.show");
     */
    public name(routeName: string): this
    {
        this.routeMutationGuard();
        RouteName.assertValid(routeName);
        this.assignRouteName(routeName);
        return this;
    }

    /**
     * Opt this route OUT of the default encoded-slash rejection, allowing
     * percent-encoded path separators (`%2F` → `/`, `%5C` → `\`) to survive into
     * its parameter values.
     *
     * By default Voltis rejects a path parameter whose raw value contains `%2F`
     * or `%5C` with a `400` ({@link UnsafeRouteParameterException}) — a decoded
     * slash is the classic path-traversal / sink-confusion vector, so it is
     * refused at the boundary exactly as Apache / Tomcat / nginx do. Call this
     * only on a route that genuinely needs slash-bearing parameter values (e.g.
     * an opaque hierarchical key), and treat the resulting value as untrusted at
     * any filesystem or URL sink. Control characters remain rejected regardless.
     *
     *     router.get("/cache/:key", CacheController.show).allowEncodedSlashes();
     */
    public allowEncodedSlashes(): this
    {
        this.routeMutationGuard();
        this.enableEncodedSlashes();
        return this;
    }
}
