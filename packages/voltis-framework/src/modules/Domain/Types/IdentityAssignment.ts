import type { EntityKey } from "#voltis/modules/Domain/Types/EntityKey";

/**
 * Where an identity stands: assigned, with its id, or pending until the
 * database assigns one. A named state, so a missing id never stands in
 * for "not yet".
 */
export type IdentityAssignment<IdType extends EntityKey> =
    | { readonly state: "assigned"; readonly id: IdType }
    | { readonly state: "pending" };
