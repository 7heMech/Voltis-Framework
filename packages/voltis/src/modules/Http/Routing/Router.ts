import type { Context } from "@voltis/modules/Http/Context";
import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import { CompiledRouteTable } from "@voltis/modules/Http/Routing/CompiledRouteTable";
import { normaliseRoutePath } from "@voltis/modules/Http/Routing/RoutePath";
import type { RouteDefinition } from "@voltis/modules/Http/Routing/Types/RouteDefinition";
import type { RouteHandler } from "@voltis/modules/Http/Routing/Types/RouteHandler";

export type RouteDispatchResult =
    | {
        status: "matched";
    }
    | {
        status: "not-found";
    }
    | {
        status: "method-not-allowed";
        allowHeader: string;
    };

const emptyRouteParameters = Object.freeze({}) as Readonly<Record<string, string>>;

const routeMatchedResult = Object.freeze({
    status: "matched",
}) as RouteDispatchResult;

const routeNotFoundResult = Object.freeze({
    status: "not-found",
}) as RouteDispatchResult;

export class Router
{
    private readonly routeDefinitions: RouteDefinition[] = [];
    private compiledRouteTable: CompiledRouteTable | null = null;
    private compiled: boolean = false;

    public get(path: string, handler: RouteHandler): this
    {
        return this.registerRoute(HttpMethod.GET, path, handler);
    }

    public head(path: string, handler: RouteHandler): this
    {
        return this.registerRoute(HttpMethod.HEAD, path, handler);
    }

    public post(path: string, handler: RouteHandler): this
    {
        return this.registerRoute(HttpMethod.POST, path, handler);
    }

    public put(path: string, handler: RouteHandler): this
    {
        return this.registerRoute(HttpMethod.PUT, path, handler);
    }

    public patch(path: string, handler: RouteHandler): this
    {
        return this.registerRoute(HttpMethod.PATCH, path, handler);
    }

    public delete(path: string, handler: RouteHandler): this
    {
        return this.registerRoute(HttpMethod.DELETE, path, handler);
    }

    public options(path: string, handler: RouteHandler): this
    {
        return this.registerRoute(HttpMethod.OPTIONS, path, handler);
    }

    public compile(): this
    {
        if (this.compiled)
        {
            return this;
        }

        this.compiledRouteTable = CompiledRouteTable.compile(this.routeDefinitions);
        this.compiled = true;

        return this;
    }

    public count(): number
    {
        if (this.compiledRouteTable !== null)
        {
            return this.compiledRouteTable.count();
        }

        return this.routeDefinitions.length;
    }

    public async dispatch(context: Context): Promise<RouteDispatchResult>
    {
        const compiledRouteTable = this.requireCompiledRouteTable();
        const compiledRouteBucket = compiledRouteTable.findBucket(context.request.normalisedPath);

        // Defensive programming: clear the matched route metadata to avoid any potential side effects.
        context.request.clearMatchedRoute();

        if (compiledRouteBucket === undefined)
        {
            return routeNotFoundResult;
        }

        const routeDefinition = compiledRouteTable.findRoute(compiledRouteBucket, context.request.method);

        if (routeDefinition === null)
        {
            return {
                status: "method-not-allowed",
                allowHeader: compiledRouteBucket.allowHeader,
            };
        }

        context.request.setMatchedRoute(routeDefinition.method, routeDefinition.path, emptyRouteParameters);
        await routeDefinition.handler(context);

        return routeMatchedResult;
    }

    private registerRoute(method: HttpMethod, path: string, handler: RouteHandler): this
    {
        if (this.compiled)
        {
            throw new Error("Cannot register routes after the router has been compiled.");
        }

        const routeDefinition: RouteDefinition = Object.freeze({
            method: method,
            path: normaliseRoutePath(path),
            handler: handler,
            name: null,
        });

        this.routeDefinitions.push(routeDefinition);

        return this;
    }

    private requireCompiledRouteTable(): CompiledRouteTable
    {
        if (this.compiledRouteTable === null)
        {
            throw new Error("Cannot dispatch requests before the router has been compiled.");
        }

        return this.compiledRouteTable;
    }
}
