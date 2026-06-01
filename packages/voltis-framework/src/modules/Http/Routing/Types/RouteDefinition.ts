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
    // Media types this route declares it can produce, for the content-
    // negotiation `produces` gate. Empty = gate off (opt-in). The array is
    // mutable until `Router.compile()` freezes it (mirroring `middleware`'s
    // inner arrays); consumers must treat it as read-only.
    readonly produces: string[];
};

export type RouteDefinition = {
    readonly method: HttpMethod;
    readonly path: string;
    readonly handler: RouteHandler;
    readonly name: string | null;
    readonly metadata: RouteDefinitionMetadata;
};
