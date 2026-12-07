import type { ActiveImpersonation } from "@voltis/modules/Auth/Types/ActiveImpersonation";
import type { IdentifiedUser } from "@voltis/modules/Auth/Types/IdentifiedUser";

/** An impersonation in force for a request: its record, and the user the request acts as because of it. */
export type ImpersonatedUser = {
    readonly details: ActiveImpersonation;
    readonly target: IdentifiedUser;
};
