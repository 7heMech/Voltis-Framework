import type { ActiveImpersonation } from "@voltis/modules/Auth/Types/ActiveImpersonation";

/**
 * What a session holds as its impersonation state:
 *
 * - `absent`: it holds none, so nobody is signed in as another user.
 * - `held`: it holds `impersonation`, every field of it checked.
 * - `invalid`: it holds a value that is not a state. Stored values come
 *   from outside the process, so such a value is removed, and is never
 *   read as an impersonation.
 */
export type ImpersonationStateReading =
    | { readonly state: "absent" }
    | { readonly state: "held"; readonly impersonation: ActiveImpersonation }
    | { readonly state: "invalid" };
