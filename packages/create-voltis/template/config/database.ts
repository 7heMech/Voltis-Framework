import { env } from 'voltis/config';
import { DatabaseSsl } from 'voltis/database';
import type { DatabaseConfigShape } from 'voltis/database';

export const databaseConfig: DatabaseConfigShape = {
    /**
     * The connection used by db() / DB when no name is given.
     * Set to null to declare "this app uses no database" — boot then shows
     * "Database  not configured" and any db() use throws
     * DatabaseNotConfiguredError.
     */
    default: 'primary',

    /**
     * Boot-time liveness check against every configured connection.
     *   'off'     — no check
     *   'warn'    — check, report in the boot output, continue on failure   (default)
     *   'require' — check, fail the boot on failure (recommended in production)
     *
     * TODO (before launch): use 'require' in production, so a server that
     * cannot reach its database does not start.
     */
    bootCheck: 'warn',
    bootCheckTimeoutMs: 3_000,

    /**
     * Shutdown drain: how long in-flight queries get to finish before
     * their connections are force-closed — ONE shared window, all pools
     * draining concurrently. Clamped at shutdown to the budget remaining
     * of app.shutdown.timeoutMs; setting it at or above that ceiling
     * fails the boot.
     */
    shutdownDrainGraceMs: 5_000,

    /**
     * Slow-statement observability on the Database channel. Queries over
     * slowQueryMs warn with the statement text and parameter COUNT (values
     * are never logged, and a slow unsafeRaw withholds its text entirely);
     * transactions over slowTransactionMs warn with the span, statement
     * count and retry count — never any statement text. null → that
     * signal off.
     */
    logging: {
        slowQueryMs: null,              // e.g. 500
        slowTransactionMs: null,        // e.g. 2_000
    },

    /**
     * Transaction defaults behind db().transaction(...) — every per-call
     * option overrides its setting here.
     */
    transactions: {
        /**
         * Automatic re-runs on deadlock / serialisation failure, outermost
         * transactions only. Enable once side effects live in afterCommit
         * hooks — that is what makes re-running safe.
         */
        defaultRetries: 0,              // e.g. 3

        /**
         * The server terminates a session idle inside a transaction this
         * long (the pool heals from it) — the deep safety net for leaked
         * beginTransaction() handles. It never reclaims an abandoned
         * stream() — a suspended cursor looks active to the server, not
         * idle; streaming.idleTimeoutMs is that net. null → off.
         */
        idleInTransactionTimeoutMs: null,   // e.g. 60_000

        /**
         * 'log' — a failing afterCommit hook is logged at error level and
         * the remaining hooks still run (the commit already stood). The
         * hooks include a commit's domain event releases and the events
         * declared on a commit or a transaction.
         * 'throw' — stop at the first failure, surface AfterCommitHookError.
         */
        afterCommitHookFailure: 'log',
    },

    /**
     * Statement annotations — a sqlcommenter-style trailing comment on
     * every statement (route or command, request id), so pg_stat_activity
     * and the server log trace a query to its origin.
     */
    annotations: {
        enabled: false,                 // e.g. true
    },

    /**
     * Streaming — the idle watchdog for stream() consumers. A stream holds
     * its connection between pulls; when this window passes with no pull,
     * the cursor is closed, the connection released, and the next pull
     * rejects with StreamIdleTimeoutError. An abandoned stream looks active
     * to the server — idle-session timeouts never reclaim it — so this
     * window is the safeguard. null → off: cutting off a slow consumer is
     * an operator's decision. stream({ idleTimeoutMs }) overrides per call.
     */
    streaming: {
        idleTimeoutMs: null,            // e.g. 30_000
    },

    /**
     * The unit of work — what repositories load and stage, and commit()
     * writes. When an HTTP request, console command or job completes, it
     * warns about staged writes that were never committed and afterCommit()
     * callbacks no commit took and, outside production, about tracked
     * objects that changed but were never staged.
     */
    orm: {
        /**
         * Warn when one request or command tracks more objects than this —
         * counted per request scope, not process-wide, production included.
         * chunk() and clear() keep long loops lean. null → off.
         */
        trackedObjectWarningThreshold: 10_000,

        /**
         * Also run the changed-but-never-staged check in production. It
         * compares every tracked object when a request ends, so turn it on
         * to hunt a suspected forgotten stage(), then off again.
         */
        warnUnstagedChangesInProduction: false,
    },

    connections: {
        primary: {
            driver: 'postgres',

            /**
             * Either a single URL (cloud-style; wins over the discrete
             * fields below when set) …
             */
            url: env<string | null>('DB_URL', null),

            // … or discrete fields (dev-style).
            host: env<string>('DB_HOST', 'localhost'),
            port: env<number>('DB_PORT', 5432),
            database: env<string>('DB_DATABASE', 'voltis_dev'),
            username: env<string>('DB_USERNAME', 'voltis'),
            password: env<string | null>('DB_PASSWORD', null),

            /**
             * TLS — wired from the DB_SSL_* env vars. Unset vars say
             * NOTHING (a DB_URL's ?sslmode, if any, then decides),
             * DB_SSL_MODE=disable is the explicit plaintext choice,
             * and any combination that would otherwise silently do
             * nothing fails the boot loudly. A hand-written block works
             * here too, in libpq sslmode vocabulary:
             *   { mode: 'require' }                — encrypt, no cert verification
             *   { mode: 'verify-ca',   ca: ... }   — verify the server cert against a CA
             *   { mode: 'verify-full', ca: ... }   — verify the cert AND the hostname
             * Certificate material is an explicit path or inline PEM — never sniffed:
             *   ca: { path: '/etc/ssl/rds-ca.pem' }   or   ca: { pem: '-----BEGIN CERTIFICATE-----…' }
             * Client certificates (mutual TLS): cert: {...} and key: {...} in the same two forms.
             */
            ssl: DatabaseSsl.fromEnv(),

            /**
             * Pool tuning for this connection. Unit convention: operation
             * TIMEOUTS are milliseconds (…Ms); connection AGES are seconds
             * (…Seconds). A read/write split below gives each side its own
             * pool of the same shape, overridable inside read/write.
             */
            pool: {
                min: 0,                            // connections kept open when idle
                max: 10,                           // hard ceiling for this pool (per side)
                acquireTimeoutMs: 10_000,          // waiting callers fail loud after this
                idleTimeoutSeconds: 60,            // idle beyond this → retired (respects min)
                maxLifetimeSeconds: 1_800,         // retired at the next safe boundary after 30 min
                validatePingAfterIdleSeconds: 60,  // ping-on-acquire when idle longer than this
                resetSessionOnRelease: 'auto',     // wipe dirtied session state (temp tables, session SETs) at release
            },

            /**
             * Optional read/write split. Each side inherits every base field
             * and may override any of them (including pool). Omit both for a
             * single pool. hosts: several read replicas — one is picked at
             * random per new physical connection.
             *
             *     read: { hosts: ['replica-1.internal', 'replica-2.internal'] },
             *     write: { host: 'primary.internal' },
             */

            /**
             * Sticky read-your-writes: once an HTTP request (or console
             * command invocation) performs a write on this connection, its
             * later read-routed queries stay on the write side — replication
             * lag cannot lose your own writes. A job's attempt reads from the
             * write side from its start. Ambient via the request scope; a
             * no-op without an active frame or without a read side.
             */
            sticky: true,

            /**
             * Postgres session settings — applied to every physical
             * connection this entry opens.
             *   applicationName     what this app shows up as in pg_stat_activity
             *                       and pg_stat_statements, so ops can see WHO
             *                       holds each connection. null → app.name.
             *   searchPath          Postgres schema resolution order (PATH, but
             *                       for schemas): where a table named without a
             *                       schema is looked for, the first schema first.
             *                       The framework's install commands create their
             *                       tables in the first. null → the server's default.
             *   statementTimeoutMs  server-side limit on how long one statement
             *                       may run on this connection's sessions.
             */
            applicationName: null,
            searchPath: ['public'],              // e.g. ['app', 'public']
            statementTimeoutMs: null,            // null → no server-side statement timeout
        },

        /**
         * Additional named connections as needed. A custom prefix gives
         * each one its own TLS variable family — declare the prefixed
         * vars in env.schema.ts, mirroring the DB_SSL_* entries:
         *
         *     analytics: { driver: 'postgres', ssl: DatabaseSsl.fromEnv('ANALYTICS_DB_SSL'), ... },
         */
    },
};
