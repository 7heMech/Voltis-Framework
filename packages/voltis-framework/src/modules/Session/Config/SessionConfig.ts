import type { Duration } from "@voltis/modules/DateTime/Duration";
import type { SessionSameSite } from "@voltis/modules/Session/Enums/SessionSameSite";
import type { SessionUserIdType } from "@voltis/modules/Session/Enums/SessionUserIdType";

/** The `session.cookie` block: the cookie that carries a session's ID. */
export type SessionCookieConfig = {
    /**
     * The cookie's name. Required. A `__Host-` name is the safest choice
     * where every request arrives over HTTPS.
     */
    readonly name: string;

    /** `/` when omitted. */
    readonly path?: string;

    /** `null`, the default, sends the cookie to the host that set it and no other. */
    readonly domain?: string | null;

    /**
     * `auto`, the default, marks the cookie `Secure` in production and on
     * any request that arrived over HTTPS.
     */
    readonly secure?: "auto" | boolean;

    /** `lax` when omitted. */
    readonly sameSite?: SessionSameSite;

    /**
     * When true the cookie carries no lifetime, so the browser drops it when
     * it closes. Otherwise it lasts until the session's own deadline.
     */
    readonly expireOnClose?: boolean;
};

/** The `session.lock` block: the lease a route takes with the lock middleware. */
export type SessionLockConfig = {
    /** How long a lease holds before another request may take it. */
    readonly lease?: Duration;

    /** How long a request waits for a lease another request holds. */
    readonly wait?: Duration;
};

/** The shape of `config/session.ts`. */
export type SessionConfigShape = {
    /** Whether sessions are on. On when omitted. */
    readonly enabled?: boolean;

    /** Where sessions are stored. Required. `database` is the only store today. */
    readonly driver: "database";

    /** The database connection the table is on. `null`, the default, is the default connection. */
    readonly connection?: string | null;

    /** The table's name. */
    readonly table?: string;

    /** The type of the `user_id` column, fixed once the table is installed. */
    readonly userIdType?: SessionUserIdType;

    /** A session unused for this long has expired. */
    readonly idleTimeout?: Duration;

    /** A session expires this long after it was created, however much it is used. */
    readonly absoluteTimeout?: Duration;

    /**
     * How often a session that is in use, but unchanged, has its last
     * activity written. Idle expiry is accurate to within this.
     */
    readonly activityRenewalInterval?: Duration;

    readonly cookie: SessionCookieConfig;

    readonly lock?: SessionLockConfig;

    /**
     * What `flashInput()` and `withInput()` leave out of the input they
     * keep for the next request. The two lists apply together: an input
     * is left out when either one matches its name, at any depth and
     * whatever the name's case. The form's own `_token` field is never
     * flashed, whatever they hold.
     */
    readonly input?: {
        /**
         * An input whose name contains one of these is never flashed:
         * `password` leaves out `newPassword` and `password_confirmation`
         * as well. `password` and `token` when omitted.
         */
        readonly neverFlashContaining?: readonly string[];

        /**
         * An input whose whole name is one of these is never flashed. It is
         * for a name too short or too common to match by what it contains:
         * `pin` here leaves out `pin`, and not `shipping`. Empty when
         * omitted.
         */
        readonly neverFlash?: readonly string[];
    };

    readonly prune?: {
        /**
         * The queue connection the hourly prune of expired sessions runs on.
         * `null`, the default, is the default queue connection.
         */
        readonly queueConnection?: string | null;
    };
};
