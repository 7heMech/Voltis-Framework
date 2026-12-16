import type { CompiledRouteRecord } from "#voltis/modules/Http/Routing/Internal/CompiledRouteRecord";
import type { RouteDefinition } from "#voltis/modules/Http/Routing/Types/RouteDefinition";

// An opaque handle returned by Router.resolve() that packages the matched route record
// for use in Router.executeMatchedRoute(). This is an internal framework type and is
// not exposed in the public module API.
export class MatchedRouteHandle
{
    private readonly compiledRouteRecord: CompiledRouteRecord;
    private readonly answersAsFallback: boolean;

    public constructor(compiledRouteRecord: CompiledRouteRecord, answersAsFallback: boolean)
    {
        this.compiledRouteRecord = compiledRouteRecord;
        this.answersAsFallback = answersAsFallback;
    }

    public get definition(): RouteDefinition
    {
        return this.compiledRouteRecord.definition;
    }

    public get handler(): RouteDefinition["handler"]
    {
        return this.compiledRouteRecord.definition.handler;
    }

    /**
     * Whether this is the application's fallback route, which answers a
     * page request no route matched. Its path never matched the
     * request's, so the request carries no matched route and no route
     * parameters.
     */
    public get isFallback(): boolean
    {
        return this.answersAsFallback;
    }
}
