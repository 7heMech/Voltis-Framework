import { DynamicRouteCompiler, type DynamicRouteCompileEntry } from "@voltis/modules/Http/Routing/Dynamic/DynamicRouteCompiler";
import { DynamicRouteMatcher } from "@voltis/modules/Http/Routing/Dynamic/DynamicRouteMatcher";
import { DynamicRoutePatternCompiler } from "@voltis/modules/Http/Routing/Dynamic/DynamicRoutePatternCompiler";
import type { RoutePatternVariant } from "@voltis/modules/Http/Routing/Dynamic/DynamicRoutePattern";
import type { CompiledRouteRecord } from "@voltis/modules/Http/Routing/Internal/CompiledRouteRecord";
import { RegexRouteMatcher } from "@voltis/modules/Http/Routing/RegexRouteMatcher";
import { StaticRouteTable } from "@voltis/modules/Http/Routing/StaticRouteTable";
import type { RouteDefinition } from "@voltis/modules/Http/Routing/Types/RouteDefinition";

export type CompiledRouterArtifacts = {
    readonly staticRouteTable: StaticRouteTable;
    readonly dynamicRouteMatcher: DynamicRouteMatcher;
    readonly regexRouteMatcher: RegexRouteMatcher;
    readonly compiledRouteCount: number;
};

export class RouteCompiler
{
    private readonly routeDefinitions: readonly RouteDefinition[];
    private readonly routePatternCompiler: DynamicRoutePatternCompiler;

    public constructor(routeDefinitions: readonly RouteDefinition[])
    {
        this.routeDefinitions = routeDefinitions;
        this.routePatternCompiler = new DynamicRoutePatternCompiler();
    }

    public compile(): CompiledRouterArtifacts
    {
        const staticRouteRecords: CompiledRouteRecord[] = [];
        const dynamicRouteEntries: DynamicRouteCompileEntry[] = [];

        for (const routeDefinition of this.routeDefinitions)
        {
            const routePatternVariants = this.routePatternCompiler.compile(routeDefinition.path);

            for (const routePatternVariant of routePatternVariants)
            {
                const compiledRouteRecord = this.createCompiledRouteRecord(routeDefinition, routePatternVariant);

                if (routePatternVariant.isStatic)
                {
                    staticRouteRecords.push(compiledRouteRecord);
                    continue;
                }

                dynamicRouteEntries.push({
                    record: compiledRouteRecord,
                    variant: routePatternVariant,
                });
            }
        }

        const staticRouteTable = StaticRouteTable.compile(staticRouteRecords);
        const compiledDynamicRouting = new DynamicRouteCompiler(dynamicRouteEntries).compile();

        return {
            staticRouteTable: staticRouteTable,
            dynamicRouteMatcher: compiledDynamicRouting.dynamicRouteMatcher,
            regexRouteMatcher: compiledDynamicRouting.regexRouteMatcher,
            compiledRouteCount: staticRouteRecords.length + compiledDynamicRouting.compiledRouteCount,
        };
    }

    private createCompiledRouteRecord(
        routeDefinition: RouteDefinition,
        routePatternVariant: RoutePatternVariant
    ): CompiledRouteRecord
    {
        return Object.freeze({
            definition: routeDefinition,
            compiledPath: routePatternVariant.matchPath,
            parameterNames: routePatternVariant.parameterNames,
            priorityVector: routePatternVariant.specificityVector,
        });
    }

}
