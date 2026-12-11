import type { AuthUser } from "#voltis/modules/Auth/Types/AuthUser";

/**
 * The app's rule for who may sign in as whom, given to
 * `Auth.configure()` as `allowImpersonationWhen`. It is handed the
 * signed-in user and the user they ask to be signed in as, and allows
 * it only by answering exactly `true`, or a promise of it.
 */
export type ImpersonationRule = (signedInUser: AuthUser, targetUser: AuthUser) => boolean | Promise<boolean>;
