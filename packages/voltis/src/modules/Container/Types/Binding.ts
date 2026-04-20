import type { Lifetime } from "@voltis/modules/Container/Types/Lifetime";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import type { ServiceToken } from "@voltis/modules/Container/Types/ServiceToken";

export type Binding = {
    readonly token: ServiceToken;
    readonly implementation: ServiceConstructor;
    readonly lifetime: Lifetime;
};
