import type { CompiledRouteRecord } from "@voltis/modules/Http/Routing/Internal/CompiledRouteRecord";
import type { RouteDefinition } from "@voltis/modules/Http/Routing/Types/RouteDefinition";

// An opaque handle returned by Router.resolve() that packages the matched route record
// for use in Router.executeMatchedRoute(). This is an internal framework type and is
// not exposed in the public module API.
export class MatchedRouteHandle
{
    private readonly compiledRouteRecord: CompiledRouteRecord;

    public constructor(compiledRouteRecord: CompiledRouteRecord)
    {
        this.compiledRouteRecord = compiledRouteRecord;
    }

    public get definition(): RouteDefinition
    {
        return this.compiledRouteRecord.definition;
    }

    public get handler(): RouteDefinition["handler"]
    {
        return this.compiledRouteRecord.definition.handler;
    }
}
