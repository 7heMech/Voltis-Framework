import type { RouteDefinition } from "#voltis/modules/Http/Routing/Types/RouteDefinition";

export type CompiledRouteRecord = {
    readonly definition: RouteDefinition;
    readonly compiledPath: string;
    readonly parameterNames: readonly string[];
    readonly priorityVector: readonly number[];
};
