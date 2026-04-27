import type { MiddlewareGroupRegistrar } from "@voltis/modules/Http/Middleware/MiddlewareGroupRegistrar";
import type { MiddlewareAliasRegistrar } from "@voltis/modules/Http/Middleware/MiddlewareAliasRegistrar";

export type MiddlewareRegistrationContext = {
    readonly group: MiddlewareGroupRegistrar;
    readonly alias: MiddlewareAliasRegistrar;
};
