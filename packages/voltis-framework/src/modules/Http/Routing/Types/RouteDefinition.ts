import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import type { RouteBodyLimit } from "@voltis/modules/Http/Routing/Types/RouteBodyLimit";
import type { RouteCorsDefinition } from "@voltis/modules/Http/Cors/Types/RouteCors";
import type { RouteSecurityHeadersDefinition } from "@voltis/modules/Http/SecurityHeaders/Types/RouteSecurityHeaders";
import type { RouteHandler } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import type { RouteMiddlewareDefinition } from "@voltis/modules/Http/Routing/Types/RouteMiddleware";
import type { RouteInputTransformsDefinition } from "@voltis/modules/Http/Routing/Types/RouteInputTransforms";

export type RouteDefinitionMetadata = {
    readonly namePrefix: string | null;
    // This route's OWN name, as set via `.name(...)` on the route builder
    // (null until set). Mutable until `Router.compile()` freezes the metadata
    // object — the `produces` / `bodyLimit` pattern, but a scalar, so the
    // builder reassigns it through a setter closure rather than mutating a
    // shared handle. The addressable FULL name is `namePrefix` joined to this
    // via `RouteName.merge` at compile time; a group prefix alone never names
    // a route.
    name: string | null;
    readonly domain: string | null;
    readonly subdomain: string | null;
    readonly middleware: RouteMiddlewareDefinition;
    // Per-route input-transform opt-outs, populated via `.withoutInputTransform(...)`.
    // The global transform list and its apply order are owned by the HTTP kernel's
    // `inputTransforms` declaration; a route can only EXCLUDE entries, never add or
    // reorder — so this carries just an `excluded` list (the parallel to
    // `middleware.excluded`). Inherited/cloned alongside `middleware` for group support.
    readonly inputTransforms: RouteInputTransformsDefinition;
    readonly cors: RouteCorsDefinition;
    // Per-route security-header opt-out holder (`inherit` = stamp the
    // configured defaults, `disabled` = stamp nothing for this route,
    // error renders included). Mutated via `.withoutSecurityHeaders()` on
    // the route builder before compilation — the CORS pattern — and
    // frozen by `Router.compile()`.
    readonly securityHeaders: RouteSecurityHeadersDefinition;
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
    // Opt-in (default `false`): allow percent-encoded path separators (`%2F`,
    // `%5C`) to survive decoding into this route's parameter values. Off by
    // default — encoded slashes are rejected as unsafe (the path-traversal
    // vector), matching the secure default of Apache / Tomcat / nginx. Set via
    // `.allowEncodedSlashes()` on the route builder, or the group option of the
    // same name (closest-wins inheritance, like `domain`). Mutable until
    // `Router.compile()` freezes the metadata, like `name`. Control characters
    // are ALWAYS rejected regardless of this flag — there is no opt-in for them.
    allowEncodedSlashes: boolean;
};

export type RouteDefinition = {
    readonly method: HttpMethod;
    readonly path: string;
    readonly handler: RouteHandler;
    readonly metadata: RouteDefinitionMetadata;
};
