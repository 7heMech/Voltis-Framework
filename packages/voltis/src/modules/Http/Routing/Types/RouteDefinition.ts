import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import type { RouteCorsDefinition } from "@voltis/modules/Http/Cors/Types/RouteCors";
import type { RouteHandler } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import type { RouteMiddlewareDefinition } from "@voltis/modules/Http/Routing/Types/RouteMiddleware";

export type RouteDefinitionMetadata = {
    readonly namePrefix: string | null;
    readonly domain: string | null;
    readonly subdomain: string | null;
    readonly middleware: RouteMiddlewareDefinition;
    readonly cors: RouteCorsDefinition;
};

export type RouteDefinition = {
    readonly method: HttpMethod;
    readonly path: string;
    readonly handler: RouteHandler;
    readonly name: string | null;
    readonly metadata: RouteDefinitionMetadata;
};
