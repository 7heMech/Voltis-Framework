import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import type { RouteBodyLimit } from "@voltis/modules/Http/Routing/Types/RouteBodyLimit";
import type { RouteCorsDefinition } from "@voltis/modules/Http/Cors/Types/RouteCors";
import type { RouteHandler } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import type { RouteMiddlewareDefinition } from "@voltis/modules/Http/Routing/Types/RouteMiddleware";

export type RouteDefinitionMetadata = {
    readonly namePrefix: string | null;
    readonly domain: string | null;
    readonly subdomain: string | null;
    readonly middleware: RouteMiddlewareDefinition;
    readonly cors: RouteCorsDefinition;
    // Per-route body-size override holder (null maxBytes = inherit the
    // global `http.maxBodySize`). The route builder mutates this same
    // holder via `.maxBodySize(...)` before compilation — the CORS
    // pattern — and `Router.compile()` freezes it.
    readonly bodyLimit: RouteBodyLimit;
    // Media types this route declares it can produce, for the content-
    // negotiation `produces` gate. Empty = gate off (opt-in). Typed
    // `readonly string[]` so consumers (the kernel's produces gate, userland)
    // cannot mutate it — the compile-time contract matching the runtime
    // `Object.freeze` that `Router.compile()` applies. The route builder mutates
    // a separate `string[]` handle to the same array before compilation; once
    // frozen, the type and the runtime agree it is immutable.
    readonly produces: readonly string[];
};

export type RouteDefinition = {
    readonly method: HttpMethod;
    readonly path: string;
    readonly handler: RouteHandler;
    readonly name: string | null;
    readonly metadata: RouteDefinitionMetadata;
};
