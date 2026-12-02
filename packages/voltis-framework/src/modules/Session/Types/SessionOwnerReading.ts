import type { SessionOwner } from "@voltis/modules/Session/Types/SessionOwner";

/**
 * What the row reader made of a stored row read with its id and user
 * alone: the owner, or the name of the first field that was outside its
 * domain.
 */
export type SessionOwnerReading =
    | { readonly outcome: "read"; readonly owner: SessionOwner }
    | { readonly outcome: "refused"; readonly field: string };
