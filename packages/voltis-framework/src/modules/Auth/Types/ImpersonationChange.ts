import type { ImpersonationEndReason } from "#voltis/modules/Auth/Enums/ImpersonationEndReason";
import type { ActiveImpersonation } from "#voltis/modules/Auth/Types/ActiveImpersonation";

/**
 * What one request changed about its session's impersonation, read
 * once the request's session has been saved: the one it ended, the one
 * it started, both, or neither.
 */
export type ImpersonationChange = {
    readonly ended: { readonly impersonation: ActiveImpersonation; readonly reason: ImpersonationEndReason } | null;

    /** `reason` is what `impersonate()` was given as why, or `null` when it was given none. */
    readonly started: { readonly impersonation: ActiveImpersonation; readonly reason: string | null } | null;
};
