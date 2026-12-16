import { RouteCorsMode } from "#voltis/modules/Http/Cors/Enums/RouteCorsMode";
import type { RouteCorsDefinition } from "#voltis/modules/Http/Cors/Types/RouteCors";

/**
 * A fresh per-route CORS holder in the starting state: inherit the global
 * `config/cors.ts` policy. Every route and root group begins with one.
 */
export function createInheritedRouteCorsDefinition(): RouteCorsDefinition
{
    return {
        mode: RouteCorsMode.INHERIT,
        config: null,
    };
}
