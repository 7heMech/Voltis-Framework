// Composed over `queue-live-app` as `modules/AuthProbe/Application/ImpersonationRule.ts`.
import type { ImpersonationRule } from "#voltis/modules/Auth/Types/ImpersonationRule";
import { AdminRole } from "../../ImpersonationProbe/Domain/AdminRole";

/**
 * The rule the live cases about signing in as another user compose in
 * place of the shared module's: only an admin may sign in as another
 * user. Those cases need a rule a case can make answer no, to show a
 * refusal, and an admin demoted while an impersonation lasts.
 *
 * Its import names the ImpersonationProbe folder from two levels up, so
 * it resolves both where the file is kept and where it is composed, in
 * the AuthProbe module's `Application/` folder.
 */
export const impersonationRule: ImpersonationRule = (signedInUser) => AdminRole.isHeldBy(signedInUser);
