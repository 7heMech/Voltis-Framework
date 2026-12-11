import type { EntityIdentityProtocol } from "#voltis/modules/Domain/Internal/EntityIdentityProtocol";
import type { EntityKey } from "#voltis/modules/Domain/Types/EntityKey";
import type { IdentityAssignment } from "#voltis/modules/Domain/Types/IdentityAssignment";

/**
 * Any object implementing the identity protocol: an `Entity` from any
 * bundle copy, recognised by its three protocol methods rather than by
 * class.
 */
export type EntityIdentityCarrier = {
    [EntityIdentityProtocol.ASSIGN](id: EntityKey): void;
    [EntityIdentityProtocol.CLEAR](): void;
    [EntityIdentityProtocol.READ](): IdentityAssignment<EntityKey>;
};
