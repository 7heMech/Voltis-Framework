import type { Context } from "@voltis/modules/Http/Context";
import type { HttpRequest } from "@voltis/modules/Http/HttpRequest";
import type { ControllerActionReference } from "@voltis/modules/Http/Controllers/ControllerActionReference";
import type { RouteParamValues } from "@voltis/modules/Http/Routing/Types/RoutePathParams";

export type RouteContext<RouteParams extends object = RouteParamValues> = Omit<Context, "request"> & {
    readonly request: HttpRequest<RouteParams>;
};

export type RoutePlainHandler<RouteParams extends object = RouteParamValues> = (
    context: RouteContext<RouteParams>
) => void | Promise<void>;

export type RouteHandler<RouteParams extends object = RouteParamValues> =
    | RoutePlainHandler<RouteParams>
    | ControllerActionReference;
