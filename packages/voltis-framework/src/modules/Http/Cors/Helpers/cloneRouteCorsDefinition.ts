import type { RouteCorsDefinition } from "@voltis/modules/Http/Cors/Types/RouteCors";

/**
 * An independent copy of a route's CORS holder — group inheritance clones
 * the group's state into each route (and child group) so a `.cors(...)` or
 * `.withoutCors()` on one can never leak into siblings.
 *
 * The normalised `config` is carried by reference rather than deep-copied:
 * `.cors(...)` replaces it wholesale and `.withoutCors()` nulls it, so no
 * route ever mutates a config another route can observe.
 */
export function cloneRouteCorsDefinition(routeCorsDefinition: RouteCorsDefinition): RouteCorsDefinition
{
    return {
        mode: routeCorsDefinition.mode,
        config: routeCorsDefinition.config,
    };
}
