import { RouteName } from "@voltis/modules/Http/Routing/RouteName";
import { RoutePatternParser } from "@voltis/modules/Http/Routing/Dynamic/RoutePatternParser";
import { DuplicateRouteNameError } from "@voltis/modules/Http/Routing/Errors/DuplicateRouteNameError";
import { UnknownRouteNameError } from "@voltis/modules/Http/Routing/Errors/UnknownRouteNameError";
import type { NamedRouteEntry } from "@voltis/modules/Http/Routing/Types/NamedRouteEntry";
import type { RouteDefinition } from "@voltis/modules/Http/Routing/Types/RouteDefinition";

/**
 * The compile-time index of named routes — the lookup half of reverse routing.
 *
 * Built once during `Router.compile()` from the frozen route definitions: every
 * route given an own `.name(...)` is keyed by its resolved full name (group
 * `namePrefix` joined to its own name). A route with only a group name prefix
 * and no own name is deliberately NOT addressable — it never enters the index.
 * Duplicate full names fail the boot loudly via {@link DuplicateRouteNameError}.
 */
export class NamedRouteRegistry
{
    private readonly entriesByName: ReadonlyMap<string, NamedRouteEntry>;

    private constructor(entriesByName: ReadonlyMap<string, NamedRouteEntry>)
    {
        this.entriesByName = entriesByName;
    }

    public static build(routeDefinitions: readonly RouteDefinition[]): NamedRouteRegistry
    {
        const patternParser = new RoutePatternParser();
        const entriesByName = new Map<string, NamedRouteEntry>();

        for (const routeDefinition of routeDefinitions)
        {
            // Only routes with an own name are addressable; a group name prefix
            // alone never registers a route for reverse routing.
            if (routeDefinition.metadata.name === null)
            {
                continue;
            }

            const resolvedName = RouteName.merge(
                routeDefinition.metadata.namePrefix,
                routeDefinition.metadata.name
            ) as string;

            if (entriesByName.has(resolvedName))
            {
                throw new DuplicateRouteNameError(resolvedName);
            }

            entriesByName.set(resolvedName, {
                name: resolvedName,
                path: routeDefinition.path,
                method: routeDefinition.method,
                segments: patternParser.parse(routeDefinition.path),
            });
        }

        return new NamedRouteRegistry(entriesByName);
    }

    public has(name: string): boolean
    {
        return this.entriesByName.has(name);
    }

    public find(name: string): NamedRouteEntry | null
    {
        return this.entriesByName.get(name) ?? null;
    }

    /**
     * Look up a route by name, throwing {@link UnknownRouteNameError} when it
     * is not registered. The strict counterpart to {@link find} for callers
     * (URL generation) where an unknown name is a programmer error.
     */
    public requireByName(name: string): NamedRouteEntry
    {
        const entry = this.entriesByName.get(name);

        if (entry === undefined)
        {
            throw new UnknownRouteNameError(name);
        }

        return entry;
    }
}
