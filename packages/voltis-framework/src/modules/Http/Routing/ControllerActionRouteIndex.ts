import { RouteName } from "#voltis/modules/Http/Routing/RouteName";
import { RoutePatternParser } from "#voltis/modules/Http/Routing/Dynamic/RoutePatternParser";
import { isControllerActionReference } from "#voltis/modules/Http/Controllers/ControllerActionReference";
import { readConstructorName } from "#voltis/modules/ExceptionHandling/readConstructorName";
import { UnknownRouteActionError } from "#voltis/modules/Http/Routing/Errors/UnknownRouteActionError";
import { AmbiguousRouteActionError } from "#voltis/modules/Http/Routing/Errors/AmbiguousRouteActionError";
import type { NamedRouteEntry } from "#voltis/modules/Http/Routing/Types/NamedRouteEntry";
import type { RouteDefinition } from "#voltis/modules/Http/Routing/Types/RouteDefinition";
import type { ServiceConstructor } from "#voltis/modules/Container/Types/ServiceConstructor";

/**
 * The compile-time index of routes by controller action — the lookup that
 * powers `urls.action(SomeController.method, ...)`.
 *
 * Built once during `Router.compile()` from every route whose handler is a
 * controller action reference. Keyed by the controller's constructor REFERENCE
 * (identity, not name — minification-safe, the same identity routing dispatch
 * relies on) plus the action method name. A `(controller, method)` pair bound
 * to more than one route is kept as a list so it can be reported as ambiguous
 * at generation time, rather than failing the boot for a setup that may never
 * generate a URL for that action.
 */
export class ControllerActionRouteIndex
{
    private readonly entriesByController: ReadonlyMap<ServiceConstructor, ReadonlyMap<string, readonly NamedRouteEntry[]>>;

    private constructor(
        entriesByController: ReadonlyMap<ServiceConstructor, ReadonlyMap<string, readonly NamedRouteEntry[]>>
    )
    {
        this.entriesByController = entriesByController;
    }

    public static build(routeDefinitions: readonly RouteDefinition[]): ControllerActionRouteIndex
    {
        const patternParser = new RoutePatternParser();
        const entriesByController = new Map<ServiceConstructor, Map<string, NamedRouteEntry[]>>();

        for (const routeDefinition of routeDefinitions)
        {
            const handler = routeDefinition.handler;

            if (isControllerActionReference(handler) === false)
            {
                continue;
            }

            const entry: NamedRouteEntry = {
                name: RouteName.merge(routeDefinition.metadata.namePrefix, routeDefinition.metadata.name) ?? "",
                path: routeDefinition.path,
                method: routeDefinition.method,
                segments: patternParser.parse(routeDefinition.path),
            };

            const methodEntries = ControllerActionRouteIndex.methodEntriesFor(entriesByController, handler.controllerClass);
            const existing = methodEntries.get(handler.methodName);

            if (existing === undefined)
            {
                methodEntries.set(handler.methodName, [entry]);
            }
            else
            {
                existing.push(entry);
            }
        }

        return new ControllerActionRouteIndex(entriesByController);
    }

    public requireByAction(controllerClass: ServiceConstructor, methodName: string): NamedRouteEntry
    {
        const entries = this.entriesByController.get(controllerClass)?.get(methodName);

        if (entries === undefined || entries.length === 0)
        {
            throw new UnknownRouteActionError(readConstructorName(controllerClass), methodName);
        }

        if (entries.length > 1)
        {
            throw new AmbiguousRouteActionError(readConstructorName(controllerClass), methodName, entries.length);
        }

        return entries[0]!;
    }

    private static methodEntriesFor(
        entriesByController: Map<ServiceConstructor, Map<string, NamedRouteEntry[]>>,
        controllerClass: ServiceConstructor
    ): Map<string, NamedRouteEntry[]>
    {
        const existing = entriesByController.get(controllerClass);

        if (existing !== undefined)
        {
            return existing;
        }

        const created = new Map<string, NamedRouteEntry[]>();
        entriesByController.set(controllerClass, created);
        return created;
    }
}
