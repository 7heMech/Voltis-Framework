import type { Instant } from "@voltis/modules/DateTime/Instant";
import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";
import type { PlainDataValue } from "@voltis/modules/Utilities/PlainDataCodec/Types/PlainDataValue";

/**
 * What one request's save changes on a stored session. Only what is named
 * here is written: every other key of the stored values is left as it is,
 * so two requests that change different keys both keep their changes.
 */
export type SessionSave = {
    readonly sessionId: string;

    /**
     * The hash the request loaded the session by. The save applies only
     * while the row still holds it, so a request whose ID was rotated or
     * revoked while it ran writes nothing.
     */
    readonly loadedTokenHash: string;

    readonly removedKeys: readonly string[];

    readonly changedValues: Readonly<Record<string, PlainDataValue>>;

    /** Whether the save gives the session a new ID, and the hash to store for it. */
    readonly token:
        | { readonly change: "unchanged" }
        | { readonly change: "rotated"; readonly tokenHash: string };

    /** Whether the save changes the user, and to whom. */
    readonly user:
        | { readonly change: "unchanged" }
        | { readonly change: "set"; readonly userId: SessionUserId | null };

    /** Whether the save moves the absolute deadline, and to when. */
    readonly deadline:
        | { readonly change: "unchanged" }
        | { readonly change: "moved"; readonly expiresAt: Instant };

    readonly lastActivityAt: Instant;

    readonly ipAddress: string | null;

    readonly userAgent: string | null;
};
