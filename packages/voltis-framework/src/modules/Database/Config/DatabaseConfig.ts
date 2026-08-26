import type { BootCheckMode } from "@voltis/modules/Database/Types/BootCheckMode";
import type { SslMode } from "@voltis/modules/Database/Types/SslMode";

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
     * lag cannot lose the caller's own writes. Ambient via the request
     * scope; a no-op without an active frame or without a read side.
     * Default `true` when omitted.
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
     * Server-side kill switch for runaway queries on this side's
     * sessions (Postgres counts it in milliseconds). `null` → no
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
     * the values. `null` → slow-query logging off. Default `null`.
     */
    readonly slowQueryMs: number | null;
};
