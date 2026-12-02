import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";

/** A stored session's row id and the user it belongs to, `null` for a guest's. */
export type SessionOwner = {
    readonly id: string;
    readonly userId: SessionUserId | null;
};
