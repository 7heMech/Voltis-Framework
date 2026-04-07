import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import type { RouteHandler } from "@voltis/modules/Http/Routing/Types/RouteHandler";

export type RouteDefinition = {
    method: HttpMethod;
    path: string;
    handler: RouteHandler;
    name: string | null;
};
