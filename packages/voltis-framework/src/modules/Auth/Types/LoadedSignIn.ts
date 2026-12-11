import type { ImpersonationEndReason } from "#voltis/modules/Auth/Enums/ImpersonationEndReason";
import type { SignOutReason } from "#voltis/modules/Auth/Enums/SignOutReason";
import type { ActiveImpersonation } from "#voltis/modules/Auth/Types/ActiveImpersonation";
import type { IdentifiedUser } from "#voltis/modules/Auth/Types/IdentifiedUser";
import type { ImpersonatedUser } from "#voltis/modules/Auth/Types/ImpersonatedUser";

/**
 * What the loader found out about a request's sign-in from its session,
 * as the request began.
 */
export type LoadedSignIn = {
    /** The session's own user, or `null` for a guest, a session whose user is gone included. */
    readonly sessionUser: IdentifiedUser | null;

    /** The sessions-invalidated stamp the session is established under, or `null` for a guest. */
    readonly establishedStamp: string | null;

    /** The impersonation in force for the request, or `null` when its user acts as themself. */
    readonly impersonation: ImpersonatedUser | null;

    /**
     * The impersonation the session recorded when the request began,
     * whether or not it is still in force, or `null` when it recorded
     * none that could be read.
     */
    readonly impersonationAtStart: ActiveImpersonation | null;

    /** Why the loader ended the impersonation the session recorded, or `null` when it ended none. */
    readonly impersonationEndedBy: ImpersonationEndReason | null;

    /** Why the loader took the session's own user off it, or `null` when it did not. */
    readonly signOutReason: SignOutReason | null;
};
