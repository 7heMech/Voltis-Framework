import type { DatabaseSslConfig } from "#voltis/modules/Database/Config/DatabaseConfig";
import type { ConnectionSide } from "#voltis/modules/Database/Types/ConnectionSide";

/**
 * Everything a driver needs to open ONE physical connection —
 * the fully-resolved form of a connection side's config: the `url`
 * (when set, it wins) parsed into discrete fields, side overrides
 * merged over the entry's base fields, `applicationName` defaulted to
 * `app.name`, a replica host already picked, and `ssl: false` /
 * `{ mode: "disable" }` normalised to `null` (plaintext).
 *
 * `connectionName` and `side` identify which configured entry this
 * target was resolved from — diagnostics only, never routing.
 *
 * Contains the live password: never log or stringify a target
 * directly — always describe a target in its redacted form
 * (`postgres://user:***@host:port/db`).
 */
export type ResolvedConnectionTarget = {
    readonly connectionName: string;
    readonly side: ConnectionSide;

    /** Hostname, or a unix-socket directory path. */
    readonly host: string;
    readonly port: number;
    readonly database: string;
    readonly username: string;
    readonly password: string | null;

    /** `null` = plaintext. */
    readonly ssl: DatabaseSslConfig | null;

    /** Always resolved — config value, else `app.name`. */
    readonly applicationName: string;
    readonly searchPath: readonly string[] | null;
    readonly statementTimeoutMs: number | null;

    /**
     * Driver-level cap on establishing the physical connection
     * (TCP + TLS + auth), in milliseconds. `null` means the resolver
     * stated no deadline — only the boot-time config dry-run, which
     * never opens a socket; every connecting caller passes the
     * deadline it is already enforcing so a stalled handshake cannot
     * outlive the wait that wanted it.
     */
    readonly connectTimeoutMs: number | null;
};
