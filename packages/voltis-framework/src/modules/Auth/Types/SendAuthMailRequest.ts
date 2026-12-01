import type { AuthMailKind } from "@voltis/modules/Auth/Enums/AuthMailKind";
import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";

/**
 * What a queued auth email's job carries: which email, and for whom. It
 * never carries a token, a code or a link: the worker that sends the
 * email makes those, so none is ever stored in the queue's tables.
 */
export type SendAuthMailRequest = {
    readonly kind: AuthMailKind;
    readonly userId: SessionUserId;
};
