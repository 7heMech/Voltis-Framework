import type { NormalisedCorsConfig } from "#voltis/modules/Http/Cors/Types/CorsConfig";
import type { RouteCorsMode } from "#voltis/modules/Http/Cors/Enums/RouteCorsMode";

/**
 * The per-route CORS metadata holder. Both fields stay mutable until
 * `Router.compile()` freezes route metadata — the route builder sets them
 * via `.cors(...)` and `.withoutCors()`. `config` is only meaningful in
 * `configured` mode; the other modes carry `null`. Constructed and cloned
 * via the `Helpers/` factories so group inheritance never shares one holder
 * between routes.
 */
export type RouteCorsDefinition = {
    mode: RouteCorsMode;
    config: NormalisedCorsConfig | null;
};
