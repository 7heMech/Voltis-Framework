import type { NormalisedCorsConfig } from "@voltis/modules/Http/Cors/Types/CorsConfig";

export const RouteCorsMode = {
    INHERIT: "inherit",
    CONFIGURED: "configured",
    DISABLED: "disabled",
} as const;

export type RouteCorsMode = typeof RouteCorsMode[keyof typeof RouteCorsMode];

export type RouteCorsDefinition = {
    mode: RouteCorsMode;
    config: NormalisedCorsConfig | null;
};

export function createInheritedRouteCorsDefinition(): RouteCorsDefinition
{
    return {
        mode: RouteCorsMode.INHERIT,
        config: null,
    };
}

export function cloneRouteCorsDefinition(routeCorsDefinition: RouteCorsDefinition): RouteCorsDefinition
{
    return {
        mode: routeCorsDefinition.mode,
        config: routeCorsDefinition.config,
    };
}
