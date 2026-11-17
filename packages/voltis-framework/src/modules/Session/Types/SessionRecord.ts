import type { Instant } from "@voltis/modules/DateTime/Instant";
import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";
import type { PlainDataValue } from "@voltis/modules/Utilities/PlainDataCodec/Types/PlainDataValue";

/**
 * One stored session as the module holds it: a row a driver read and the
 * row reader passed, or one about to be created. `values` holds every
 * stored key with its value still encoded.
 */
export type SessionRecord = {
    /** The row's own id, which stays the same when the session's ID rotates. */
    readonly id: string;

    /** The hash of the ID the cookie carries. The ID itself is never stored. */
    readonly tokenHash: string;

    readonly userId: SessionUserId | null;

    readonly values: Readonly<Record<string, PlainDataValue>>;

    readonly ipAddress: string | null;

    readonly userAgent: string | null;

    readonly createdAt: Instant;

    readonly lastActivityAt: Instant;

    /** The absolute deadline: the session has expired once this has passed. */
    readonly expiresAt: Instant;
};
