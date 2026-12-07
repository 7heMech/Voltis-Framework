// Composed over `queue-live-app` as `modules/AuthProbe/Application/ImpersonationRule.ts`.
import type { ImpersonationRule } from "@voltis/modules/Auth/Types/ImpersonationRule";

/**
 * The live fixture app's rule for who may sign in as another user, which
 * `AuthProbeModule` hands to `Auth.configure()`: anyone may. It is a file
 * of its own so that the live cases about a refusal compose a stricter
 * rule in its place, and the rest of the module stays the one every live
 * case shares.
 */
export const impersonationRule: ImpersonationRule = () => true;
