import type { AuthUser } from "@voltis/modules/Auth/Types/AuthUser";
import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";

/** A user as the framework hands one out, beside their id as the users table holds it. */
export type IdentifiedUser = {
    readonly id: SessionUserId;
    readonly user: AuthUser;
};
