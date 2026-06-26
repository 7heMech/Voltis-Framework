import {
    RouteMiddlewareConfigurator,
    type RouteMutationGuard,
} from "@voltis/modules/Http/Routing/Internal/RouteMiddlewareConfigurator";
import { RouteName } from "@voltis/modules/Http/Routing/RouteName";
import type { RouteBodyLimit } from "@voltis/modules/Http/Routing/Types/RouteBodyLimit";
import type { RouteCorsDefinition } from "@voltis/modules/Http/Cors/Types/RouteCors";
import type { RouteMiddlewareDefinition } from "@voltis/modules/Http/Routing/Types/RouteMiddleware";

export class RouteDefinitionBuilder extends RouteMiddlewareConfigurator
{
    // Writes the route's own name onto its (still-mutable) metadata. A setter
    // closure rather than a metadata reference keeps the builder's surface to
    // "things to mutate + a guard" — it never gains the ability to touch
    // `namePrefix`, `domain`, etc. it has no business changing.
    private readonly assignRouteName: (routeName: string) => void;

    public constructor(
        routeMiddlewareDefinition: RouteMiddlewareDefinition,
        routeCorsDefinition: RouteCorsDefinition,
        routeProduces: string[],
        routeBodyLimit: RouteBodyLimit,
        routeMutationGuard: RouteMutationGuard,
        assignRouteName: (routeName: string) => void
    )
    {
        super(routeMiddlewareDefinition, routeCorsDefinition, routeProduces, routeBodyLimit, routeMutationGuard);
        this.assignRouteName = assignRouteName;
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
}
