import type { EntityIdentityProtocol } from "@voltis/modules/Domain/Internal/EntityIdentityProtocol";
import type { EntityKey } from "@voltis/modules/Domain/Types/EntityKey";

/**
 * Any object implementing the identity protocol: an `Entity` from any
 * bundle copy, recognised by the two methods rather than by class.
 */
export type EntityIdentityCarrier = {
    [EntityIdentityProtocol.ASSIGN](id: EntityKey): void;
    [EntityIdentityProtocol.CLEAR](): void;
};
