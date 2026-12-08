import { Duration } from 'voltis/datetime';
import type { SessionConfigShape } from 'voltis/session';

export const sessionConfig: SessionConfigShape = {
    /**
     * Whether routes keep a session. The web group starts one on every
     * route it covers, and a route or group outside it can be given
     * SessionMiddleware from voltis/session on its own. Sessions are
     * stored in the database, so an app with none sets this to false,
     * which turns them off on every route. The web group's CSRF check
     * then has no session to keep a token in: it still refuses a request
     * another site sent, and checks no token.
     * `bun voltis session:install-table` creates the table.
     */
    enabled: true,

    // Where sessions are stored. 'database' is the only store today.
    driver: 'database',

    /**
     * The connection the table is on: a name from config/database.ts, or
     * null for the default connection.
     */
    connection: null,

    // Change the name if your app already has a table called that.
    table: 'sessions',

    /**
     * The type of the table's user_id column, which is the type of your
     * users table's key: 'bigint' or 'uuid'. It is fixed once the table is
     * installed: to change it, drop the table and install it again, which
     * signs every visitor out.
     */
    userIdType: 'bigint',

    // A session nobody has used for this long has expired.
    idleTimeout: Duration.ofDays(7),

    /**
     * A session expires this long after it was created, however much it is
     * used. Signing a user in starts the count again. Written in days, since
     * a month has no fixed length.
     */
    absoluteTimeout: Duration.ofDays(30),

    /**
     * How often a session that is in use, but unchanged, has its last
     * activity written. Idle expiry is accurate to within this, so it must
     * be shorter than idleTimeout.
     */
    activityRenewalInterval: Duration.ofMinutes(1),

    cookie: {
        /**
         * The cookie's name. In production, where every request arrives
         * over HTTPS, '__Host-user_session' is safer: a browser accepts a
         * '__Host-' cookie only from this exact host, so no other subdomain
         * can plant one. That name needs `secure: true`, the path '/' and
         * no domain.
         *
         * TODO (before launch): in production, name it '__Host-user_session'.
         */
        name: 'user_session',

        path: '/',

        /**
         * null sends the cookie to the host that set it and no other.
         * A domain here sends it to that domain's every subdomain.
         */
        domain: null,

        /**
         * 'auto' marks the cookie Secure in production, and on any request
         * that arrived over HTTPS. true marks it always, false never.
         */
        secure: 'auto',

        // 'lax' or 'strict'.
        sameSite: 'lax',

        /**
         * true drops the cookie when the browser closes. false keeps it
         * until the session's own deadline.
         */
        expireOnClose: false,
    },

    /**
     * For routes that add the session lock middleware, which lets one
     * request at a time work on a session. `lease` is how long a request
     * holds the lock before another may take it, and `wait` how long a
     * request waits for one that is held before it is answered 503.
     */
    lock: {
        lease: Duration.ofSeconds(30),
        wait: Duration.ofSeconds(10),
    },

    /**
     * What is left out when a redirect flashes the request's input for the
     * next request. The two lists apply together: a field is left out when
     * either one matches its name, at any depth and whatever the name's
     * case. A form's own _token field is never flashed.
     */
    input: {
        /**
         * A field whose name contains one of these is left out: newPassword
         * and reset_token as much as password and token. Take an entry off
         * the list to have such a field flashed back.
         */
        neverFlashContaining: ['password', 'token'],

        /**
         * A field whose whole name is one of these is left out. Use it for
         * a name too short or too common to match by what it contains:
         * 'pin' here leaves out pin, and not shipping.
         */
        neverFlash: [],
    },

    prune: {
        /**
         * The queue connection the hourly prune of expired sessions runs
         * on: a name from config/queue.ts, or null for the default one. It
         * is scheduled only on a connection with the database driver, where
         * a worker can run it. An expired session is never loaded either
         * way, and `bun voltis session:prune` removes them by hand.
         */
        queueConnection: null,
    },
};
