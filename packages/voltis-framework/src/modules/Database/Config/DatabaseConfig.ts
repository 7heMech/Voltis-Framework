import type { AfterCommitHookFailureMode } from "#voltis/modules/Database/Types/AfterCommitHookFailureMode";
import type { SessionResetMode } from "#voltis/modules/Database/Types/SessionResetMode";
import type { BootCheckMode } from "#voltis/modules/Database/Types/BootCheckMode";
import type { SslMode } from "#voltis/modules/Database/Types/SslMode";

/**
 * Type definitions for `config/database.ts` in userland. The whole
 * tree is read by `DatabaseFrameworkModule` at framework boot: the
 * required keys (`database.default`, `database.connections`,
 * `database.bootCheck`) fail loud when absent, and every connection
 * entry is structurally validated before any socket opens.
 *
 * Unit convention throughout: operation TIMEOUTS are
 * milliseconds (`…Ms`); connection AGES are seconds (`…Seconds`) —
 * lifetimes are human-scale numbers.
 */
export type DatabaseConfigShape = {
    /**
     * The connection used by `db()` / `DB` when no name is given.
     * Set to `null` to declare "this app uses no database" — boot then
     * reports `not configured` and any `db()` use throws
     * `DatabaseNotConfiguredError`. Absence never encodes meaning:
     * the no-database state is this explicit `null`, never a missing
     * key.
     */
    readonly default: string | null;

    /**
     * Boot-time liveness check against every configured connection.
     * See `BootCheckMode` — `"off"` | `"warn"` (default) | `"require"`.
     */
    readonly bootCheck: BootCheckMode;

    /**
     * Per-connection budget for the boot-check ping, in milliseconds.
     * Default `3_000` when omitted.
     */
    readonly bootCheckTimeoutMs?: number;

    /**
     * The shutdown drain's in-use grace: how long in-flight queries
     * get to finish once shutdown reaches the database, before their
     * connections are force-closed. ONE shared window — every
     * instantiated pool drains concurrently inside it, so the total
     * database drain time is this value, never `pools × this value`.
     * `0` force-closes immediately.
     *
     * Foolproof against the overall shutdown ceiling
     * (`app.shutdown.timeoutMs`) twice over: setting it AT OR ABOVE
     * that ceiling fails the boot, and at drain time the effective
     * grace is clamped to the budget actually remaining (earlier
     * shutdown steps may have spent most of it) — with a warning when
     * the clamp bites. Default `5_000`.
     */
    readonly shutdownDrainGraceMs?: number;

    /** Named connection entries. Keys are the names `db("name")` accepts. */
    readonly connections: { readonly [connectionName: string]: DatabaseConnectionConfig };

    /** Query observability settings. Omitted → everything off. */
    readonly logging?: DatabaseLoggingConfig;

    /** Transaction behaviour settings. Omitted → every default below applies. */
    readonly transactions?: DatabaseTransactionsConfig;

    /** Statement annotation settings. Omitted → annotations off. */
    readonly annotations?: DatabaseAnnotationsConfig;

    /** Streaming settings. Omitted → the idle watchdog is off. */
    readonly streaming?: DatabaseStreamingConfig;

    /** Unit-of-work settings. Omitted → every default below applies. */
    readonly orm?: DatabaseOrmConfig;
};

/**
 * One named connection entry. An entry carries the same target fields
 * as a read/write side (`ConnectionSideConfig`) — declaring `read`
 * and/or `write` gives each side its own pool inheriting every base
 * field, with the side's own fields overriding field-for-field.
 * Omit both for a single pool.
 */
export type DatabaseConnectionConfig = ConnectionSideConfig & {
    /**
     * The driver this entry speaks. `"postgres"` is the only
     * supported driver; the union widens (`"mysql"`, …) as dialects
     * land — the seam is deliberate.
     */
    readonly driver: "postgres";

    /** Read-side overrides — including `hosts` for replica fan-out. */
    readonly read?: ReadConnectionSideConfig;

    /** Write-side overrides. */
    readonly write?: ConnectionSideConfig;

    /**
     * Sticky read-your-writes: once an HTTP request or console
     * command invocation performs a write on this connection, its
     * later read-routed queries stay on the write side — replication
     * lag cannot lose the caller's own writes. A job's attempt reads from
     * the write side from its start. Ambient via the request scope; a
     * no-op without an active frame or without a read side. Default
     * `true` when omitted.
     */
    readonly sticky?: boolean;
};

/**
 * The overridable connection-target fields shared by a connection
 * entry and its `read` / `write` sides. Every field is optional at the
 * type level; `register()` validates that each resolved side amounts
 * to one complete target (a `url`, or discrete fields) at boot.
 */
export type ConnectionSideConfig = {
    /**
     * A single connection URL (cloud-provider style,
     * `postgres://user:pass@host:5432/db`). **Wins over the discrete
     * fields below when both are set**. `null` reads as unset —
     * the natural result of `env("DB_URL", null)`.
     */
    readonly url?: string | null;

    /** Hostname, or a unix-socket directory path (e.g. `/var/run/postgresql`). */
    readonly host?: string;

    readonly port?: number;

    readonly database?: string;

    readonly username?: string;

    /** `null` reads as "no password" (trust / socket setups). */
    readonly password?: string | null;

    /**
     * TLS in libpq `sslmode` vocabulary. Three-way on purpose:
     * absent / `undefined` says NOTHING — a `url`'s `?sslmode`, if
     * any, decides; `false` is the explicit plaintext statement
     * (equivalent to `{ mode: "disable" }`) and outranks the URL like
     * any other explicit value; a block turns TLS on.
     * `DatabaseSsl.fromEnv()` returns exactly these three, so an
     * unset `DB_SSL_*` family never masquerades as an explicit off.
     * Explicit `undefined` is admitted so that helper's unset return
     * assigns cleanly under `exactOptionalPropertyTypes`.
     */
    readonly ssl?: DatabaseSslConfig | false | undefined;

    /** Pool tuning for this side's pool. Omitted fields use the framework defaults. */
    readonly pool?: DatabasePoolConfig;

    /**
     * What this app shows up as in `pg_stat_activity` /
     * `pg_stat_statements`, so ops can see WHO holds each connection.
     * `null` → `app.name` from `config/app.ts`.
     */
    readonly applicationName?: string | null;

    /**
     * Postgres schema resolution order (PATH, but for schemas), e.g.
     * `["app", "public"]`. `null` → the server default; only needed
     * beyond the public schema.
     */
    readonly searchPath?: readonly string[] | null;

    /**
     * Server-side limit on how long one statement may run on this
     * side's sessions (Postgres counts it in milliseconds). `null` → no
     * server-side statement timeout.
     */
    readonly statementTimeoutMs?: number | null;
};

/**
 * The read side additionally accepts several replica hosts — one is
 * picked at random per new physical connection.
 */
export type ReadConnectionSideConfig = ConnectionSideConfig & {
    readonly hosts?: readonly string[];
};

/**
 * Pool tuning for one connection side. Ages are seconds,
 * timeouts are milliseconds. Defaults apply per omitted field.
 */
export type DatabasePoolConfig = {
    /** Connections kept open when idle. Default `0`. */
    readonly min?: number;

    /** Hard ceiling for this pool (per side). Default `10`. */
    readonly max?: number;

    /**
     * The full ceiling on one acquire — the FIFO wait AND any
     * connection the pool opens on the caller's behalf both count
     * against it, so a stalled connect fails loud
     * (`ConnectionAcquireTimeoutError`) at this deadline instead of
     * running to the OS connect timeout. Default `10_000`.
     */
    readonly acquireTimeoutMs?: number;

    /** Idle beyond this → retired by the reaper, respecting `min`. Default `60`. */
    readonly idleTimeoutSeconds?: number;

    /** Retired at the next safe boundary after this age — never mid-query. Default `1_800`. */
    readonly maxLifetimeSeconds?: number;

    /** Ping-on-acquire when a connection has sat idle longer than this. Default `60`. */
    readonly validatePingAfterIdleSeconds?: number;

    /**
     * Session hygiene at release: whether a connection's session state
     * (temp tables, session-level `SET`s, prepared statements,
     * `LISTEN` registrations, session advisory locks) is wiped —
     * `DISCARD ALL`, plus re-applying a configured `search_path` —
     * before it re-enters circulation. `"auto"` (the default) resets
     * only connections the framework observed being dirtied, so clean
     * traffic pays no extra round trip; `"always"` resets every
     * release; `"off"` never resets. Default `"auto"`.
     */
    readonly resetSessionOnRelease?: SessionResetMode;
};

/**
 * TLS configuration in libpq vocabulary. Certificate
 * material is explicit path or inline PEM — never sniffed. A missing
 * `ca` on the verify modes verifies against the system trust store; a
 * PRESENT `ca` under `require` upgrades it to chain verification
 * (verify-ca semantics — libpq's own `sslmode=require` + `sslrootcert`
 * behaviour, so a trust anchor is never a silent no-op); `cert` +
 * `key` together enable mutual TLS, validated as a pair at boot.
 */
export type DatabaseSslConfig = {
    readonly mode: SslMode;
    readonly ca?: CertificateSource;
    readonly cert?: CertificateSource;
    readonly key?: CertificateSource;
};

/**
 * One piece of certificate material, as an explicit file path or the
 * PEM text itself (cloud providers hand out inline PEM; ops hand out
 * paths). Exactly one form per value — the shape makes ambiguity
 * unrepresentable.
 */
export type CertificateSource =
    | { readonly path: string }
    | { readonly pem: string };

/**
 * Query observability.
 */
export type DatabaseLoggingConfig = {
    /**
     * Queries slower than this log a warning on the `Database` channel
     * with duration, connection name + side, SQL text, and parameter
     * count. Parameter VALUES are never logged — they carry PII,
     * tokens, and passwords — and a slow `unsafeRaw` withholds its
     * statement text entirely, because on that one path the text IS
     * the values. `null` → slow-query logging off. Omitted ≡ `null` —
     * the block is usable one key at a time. Default `null`.
     */
    readonly slowQueryMs?: number | null;

    /**
     * Transactions whose begin-to-settle span exceeds this log a
     * warning on the `Database` channel with the span, connection
     * name + side, statement count, and retry count — never any
     * statement text. A long transaction holds a pooled connection
     * and its locks for its whole span, so this is the "who is
     * hogging the pool" signal. Omitted ≡ `null` → off.
     */
    readonly slowTransactionMs?: number | null;
};

/**
 * Transaction behaviour — the app-wide defaults behind
 * `db().transaction(...)`; every per-call `TransactionOptions` value
 * overrides its setting here. Every key is optional with its default
 * stated on the key, so the block is usable one key at a time.
 */
export type DatabaseTransactionsConfig = {
    /**
     * How many times a class-40 failure (deadlock, serialisation
     * failure) re-runs a transaction callback from a fresh `BEGIN`
     * before the final error propagates. Consulted only at the
     * OUTERMOST scope — retry policy belongs to the transaction
     * owner. Omitted ≡ `0`: no silent re-execution of callbacks until
     * the app decides they are safe to re-run (side effects belong in
     * `afterCommit` hooks, which is what makes opting in safe).
     */
    readonly defaultRetries?: number;

    /**
     * Transaction-scoped `idle_in_transaction_session_timeout` in
     * milliseconds, applied to every transaction's begin recipe: the
     * server terminates a session idle in a transaction this long
     * (FATAL 25P03 — classified as connection loss; the pool heals).
     * The deep safety net for a leaked `beginTransaction()` handle
     * that no request-settlement net can reach. Omitted ≡ `null` →
     * off: terminating sessions is an operator's decision, never
     * sprung on workloads with legitimately long transactions.
     */
    readonly idleInTransactionTimeoutMs?: number | null;

    /**
     * What `transaction()` does when an `afterCommit` hook fails —
     * `"log"` (each failing hook logged at error level, queue
     * continues, the transaction resolves; the commit stood) or
     * `"throw"` (stop at the first failure and surface
     * `AfterCommitHookError`). Omitted ≡ `"log"`.
     */
    readonly afterCommitHookFailure?: AfterCommitHookFailureMode;
};

/**
 * Statement annotations — a sqlcommenter-style trailing comment on
 * every statement the framework sends (the route or command that
 * issued it, the request id, the framework), so `pg_stat_activity`
 * and the server log trace a statement to its origin.
 */
export type DatabaseAnnotationsConfig = {
    /** Omitted ≡ `false`: statement texts are exactly what the compilers emit. */
    readonly enabled?: boolean;
};

/**
 * Streaming — the idle watchdog behind `stream()`. Every per-call
 * `stream({ idleTimeoutMs })` value overrides its setting here.
 */
export type DatabaseStreamingConfig = {
    /**
     * A window in milliseconds: when it passes with no pull on an open
     * stream, the cursor is closed, the connection released, and the
     * next pull rejects with `StreamIdleTimeoutError`. Omitted ≡
     * `null` → off: cutting off a consumer that legitimately pauses is
     * the operator's decision. Bounded above by the JavaScript timer
     * ceiling (`2_147_483_647`) — a longer delay would fire at once.
     */
    readonly idleTimeoutMs?: number | null;
};

/**
 * Unit-of-work settings. Every key is optional with its default stated
 * on the key, so the block is usable one key at a time.
 */
export type DatabaseOrmConfig = {
    /**
     * How many objects one request scope may track before a warning
     * points at `chunk()` and `clear()`, in every environment, production
     * included. Counted per request scope — one HTTP request or one
     * console command run.
     * Positive safe integer, or `null` to turn the warning off.
     * Omitted ≡ `10_000`.
     */
    readonly trackedObjectWarningThreshold?: number | null;

    /**
     * Whether production also runs the request-end warning for tracked
     * objects changed but never staged. Outside production it always
     * runs; in production it is off by default, because it compares
     * every tracked object at the end of every request. Turn it on for a
     * while to hunt a suspected forgotten stage(), then off again.
     * Omitted ≡ `false`.
     */
    readonly warnUnstagedChangesInProduction?: boolean;
};
