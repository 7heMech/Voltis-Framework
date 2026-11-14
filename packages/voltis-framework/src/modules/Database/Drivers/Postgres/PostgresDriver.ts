import { ConnectionFailedError } from "@voltis/modules/Database/Errors/ConnectionFailedError";
import { ConnectionTargetDescriber } from "@voltis/modules/Database/Internal/ConnectionTargetDescriber";
import { PgClientAdapter } from "@voltis/modules/Database/Drivers/Postgres/Internal/PgClientAdapter";
import { PgErrorTranslator } from "@voltis/modules/Database/Drivers/Postgres/Internal/PgErrorTranslator";
import { PgTlsOptionsMapper } from "@voltis/modules/Database/Drivers/Postgres/Internal/PgTlsOptionsMapper";
import { SslMode } from "@voltis/modules/Database/Types/SslMode";
import type { ConnectionTargetResolution } from "@voltis/modules/Database/Types/ConnectionTargetResolution";
import type { DatabaseDriver } from "@voltis/modules/Database/Drivers/DatabaseDriver";
import type { DatabaseSslConfig } from "@voltis/modules/Database/Config/DatabaseConfig";
import type { DriverConnection } from "@voltis/modules/Database/Drivers/DriverConnection";
import type { ResolvedConnectionTarget } from "@voltis/modules/Database/Types/ResolvedConnectionTarget";

/**
 * The Postgres driver: resolves one side's merged configuration into
 * a connectable target and opens single physical connections with the
 * session fully established. No pooling, no retries, no healing —
 * those belong to the pool alone.
 *
 * Target resolution:
 *   - a `url` wins WHOLE: when set, every identity field (host, port,
 *     database, username, password) comes from the URL and the
 *     discrete fields are ignored entirely — no per-field mixing, so
 *     stale dev defaults can never bleed into a cloud URL setup;
 *   - the URL may carry `sslmode` (the one supported query
 *     parameter); an explicit `ssl` config block still wins over it;
 *   - `ssl: false` and `{ mode: "disable" }` normalise to a null ssl
 *     on the target — resolved means normalised;
 *   - values that feed session parameters (`statementTimeoutMs`,
 *     `searchPath`) are validated to their honest domains here,
 *     because they end up inside session-establishment SQL and
 *     startup parameters.
 *
 * Session establishment: `client_encoding=UTF8` is pinned and
 * `application_name` / `statement_timeout` applied via the STARTUP
 * packet (see `PgClientAdapter` for the verified pg mechanics);
 * `search_path`, which has no startup slot, is applied as one SET
 * with each schema name escaped — never spliced raw.
 */
export class PostgresDriver implements DatabaseDriver
{
    private static readonly DEFAULT_PORT = 5432;

    private readonly errorTranslator = new PgErrorTranslator();
    private readonly tlsOptionsMapper = new PgTlsOptionsMapper();

    public resolveTarget(resolution: ConnectionTargetResolution): ResolvedConnectionTarget
    {
        const configuredUrl = resolution.configuration.url;

        return typeof configuredUrl === "string" && configuredUrl.length > 0
            ? this.resolveFromUrl(resolution, configuredUrl)
            : this.resolveFromDiscreteFields(resolution);
    }

    public async connect(target: ResolvedConnectionTarget): Promise<DriverConnection>
    {
        const targetDescription = ConnectionTargetDescriber.describeTarget(target);

        const tlsOptions = target.ssl === null
            ? null
            : await this.tlsOptionsMapper.buildTlsOptions(target.ssl, targetDescription);

        // Composed once: applied post-connect here, and replayed by
        // resetSession() after a DISCARD ALL clobbers it.
        const searchPathSql = target.searchPath === null
            ? null
            : `set search_path to ${PostgresDriver.escapeSearchPath(target.searchPath)}`;

        const adapter = new PgClientAdapter(target, tlsOptions, this.errorTranslator, targetDescription, searchPathSql);
        await adapter.connect();

        if (searchPathSql !== null)
        {
            try
            {
                await adapter.executeRaw(searchPathSql);
            }
            catch (setupError)
            {
                // Never hand back a half-established session. close() is
                // settle-safe even when the failure killed the socket, and
                // bounded when it did not — though a stall is not reachable
                // here: the server has just answered the statement that
                // failed, so its side of the socket is open.
                await adapter.close();
                throw setupError;
            }
        }

        return adapter;
    }

    private resolveFromUrl(resolution: ConnectionTargetResolution, rawUrl: string): ResolvedConnectionTarget
    {
        const entryDescription = ConnectionTargetDescriber.describeUnresolvedEntry(
            resolution.connectionName,
            resolution.side
        );

        let parsedUrl: URL;

        try
        {
            parsedUrl = new URL(rawUrl);
        }
        catch
        {
            // Deliberately no cause: the parser error echoes the raw URL,
            // password component included.
            throw new ConnectionFailedError(entryDescription, "the connection URL is malformed");
        }

        if (parsedUrl.protocol !== "postgres:" && parsedUrl.protocol !== "postgresql:")
        {
            throw new ConnectionFailedError(
                entryDescription,
                `the connection URL scheme '${parsedUrl.protocol.slice(0, -1)}' is not supported — use postgres:// or postgresql://`
            );
        }

        const username = PostgresDriver.decodeUrlComponent(parsedUrl.username, "username", entryDescription);

        if (username.length === 0)
        {
            throw new ConnectionFailedError(entryDescription, "the connection URL names no user");
        }

        const password = parsedUrl.password.length === 0
            ? null
            : PostgresDriver.decodeUrlComponent(parsedUrl.password, "password", entryDescription);

        let host = parsedUrl.hostname;

        if (host.startsWith("[") && host.endsWith("]"))
        {
            host = host.slice(1, -1);
        }

        if (host.length === 0)
        {
            throw new ConnectionFailedError(
                entryDescription,
                "the connection URL names no host — unix sockets are configured via the discrete 'host' field"
            );
        }

        const port = parsedUrl.port.length === 0
            ? PostgresDriver.DEFAULT_PORT
            : PostgresDriver.validatePort(Number.parseInt(parsedUrl.port, 10), entryDescription);

        const databasePath = parsedUrl.pathname.startsWith("/") ? parsedUrl.pathname.slice(1) : parsedUrl.pathname;
        const database = PostgresDriver.decodeUrlComponent(databasePath, "database name", entryDescription);

        if (database.length === 0)
        {
            throw new ConnectionFailedError(entryDescription, "the connection URL names no database");
        }

        if (database.includes("/"))
        {
            throw new ConnectionFailedError(
                entryDescription,
                "the connection URL path must name exactly one database"
            );
        }

        const urlSslMode = PostgresDriver.readUrlSslMode(parsedUrl, entryDescription);

        return {
            connectionName: resolution.connectionName,
            side: resolution.side,
            host,
            port,
            database: PostgresDriver.rejectNulInStartupField(database, "database name", entryDescription),
            username: PostgresDriver.rejectNulInStartupField(username, "username", entryDescription),
            password,
            ssl: PostgresDriver.normaliseSsl(resolution.configuration.ssl, urlSslMode),
            applicationName: PostgresDriver.rejectNulInStartupField(
                resolution.configuration.applicationName ?? resolution.fallbackApplicationName,
                "applicationName",
                entryDescription
            ),
            searchPath: PostgresDriver.validateSearchPath(resolution.configuration.searchPath, entryDescription),
            statementTimeoutMs: PostgresDriver.validateStatementTimeout(
                resolution.configuration.statementTimeoutMs,
                entryDescription
            ),
            connectTimeoutMs: resolution.connectTimeoutMs ?? null,
        };
    }

    private resolveFromDiscreteFields(resolution: ConnectionTargetResolution): ResolvedConnectionTarget
    {
        const entryDescription = ConnectionTargetDescriber.describeUnresolvedEntry(
            resolution.connectionName,
            resolution.side
        );
        const configuration = resolution.configuration;

        const host = configuration.host ?? "localhost";

        if (host.length === 0)
        {
            throw new ConnectionFailedError(entryDescription, "the configured 'host' is empty");
        }

        const database = configuration.database;

        if (database === undefined || database.length === 0)
        {
            throw new ConnectionFailedError(
                entryDescription,
                "no database name is configured — set 'database', or use 'url'"
            );
        }

        const username = configuration.username;

        if (username === undefined || username.length === 0)
        {
            throw new ConnectionFailedError(
                entryDescription,
                "no username is configured — set 'username', or use 'url'"
            );
        }

        return {
            connectionName: resolution.connectionName,
            side: resolution.side,
            host,
            port: configuration.port === undefined
                ? PostgresDriver.DEFAULT_PORT
                : PostgresDriver.validatePort(configuration.port, entryDescription),
            database: PostgresDriver.rejectNulInStartupField(database, "database name", entryDescription),
            username: PostgresDriver.rejectNulInStartupField(username, "username", entryDescription),
            password: configuration.password ?? null,
            ssl: PostgresDriver.normaliseSsl(configuration.ssl, null),
            applicationName: PostgresDriver.rejectNulInStartupField(
                configuration.applicationName ?? resolution.fallbackApplicationName,
                "applicationName",
                entryDescription
            ),
            searchPath: PostgresDriver.validateSearchPath(configuration.searchPath, entryDescription),
            statementTimeoutMs: PostgresDriver.validateStatementTimeout(
                configuration.statementTimeoutMs,
                entryDescription
            ),
            connectTimeoutMs: resolution.connectTimeoutMs ?? null,
        };
    }

    /**
     * The one supported URL query parameter is `sslmode`; anything
     * else fails loud rather than being silently dropped — a dropped
     * `channel_binding` or `options` would change connection
     * behaviour behind the caller's back.
     */
    private static readUrlSslMode(parsedUrl: URL, entryDescription: string): SslMode | null
    {
        let urlSslMode: SslMode | null = null;

        for (const [parameterName, parameterValue] of parsedUrl.searchParams)
        {
            if (parameterName !== "sslmode")
            {
                throw new ConnectionFailedError(
                    entryDescription,
                    `the connection URL carries an unsupported query parameter '${parameterName}' — 'sslmode' is the only supported parameter`
                );
            }

            const matchedMode = Object.values(SslMode).find((sslMode) => sslMode === parameterValue);

            if (matchedMode === undefined)
            {
                throw new ConnectionFailedError(
                    entryDescription,
                    `the connection URL sslmode '${parameterValue}' is not supported — use disable, require, verify-ca or verify-full`
                );
            }

            urlSslMode = matchedMode;
        }

        return urlSslMode;
    }

    /**
     * The explicit `ssl` config block wins over a URL `sslmode`;
     * `false` and `{ mode: "disable" }` normalise to null (plaintext).
     */
    private static normaliseSsl(
        explicitSsl: DatabaseSslConfig | false | undefined,
        urlSslMode: SslMode | null
    ): DatabaseSslConfig | null
    {
        if (explicitSsl !== undefined)
        {
            if (explicitSsl === false || explicitSsl.mode === SslMode.Disable)
            {
                return null;
            }

            return explicitSsl;
        }

        if (urlSslMode !== null && urlSslMode !== SslMode.Disable)
        {
            return { mode: urlSslMode };
        }

        return null;
    }

    /**
     * URL components arrive percent-encoded (cloud passwords rely on
     * it). A bad escape fails loud naming the component — never
     * echoing its value, which may be the password itself.
     */
    private static decodeUrlComponent(encodedValue: string, componentLabel: string, entryDescription: string): string
    {
        try
        {
            return decodeURIComponent(encodedValue);
        }
        catch
        {
            throw new ConnectionFailedError(
                entryDescription,
                `the connection URL ${componentLabel} is not valid percent-encoding`
            );
        }
    }

    private static validatePort(port: number, entryDescription: string): number
    {
        if (Number.isSafeInteger(port) === false || port < 1 || port > 65_535)
        {
            throw new ConnectionFailedError(
                entryDescription,
                `the port ${port} is outside the legal 1-65535 range`
            );
        }

        return port;
    }

    /**
     * Feeds a startup parameter, so the domain must be honest before
     * it leaves the process: a positive integer count of milliseconds.
     */
    private static validateStatementTimeout(
        configuredTimeoutMs: number | null | undefined,
        entryDescription: string
    ): number | null
    {
        if (configuredTimeoutMs === undefined || configuredTimeoutMs === null)
        {
            return null;
        }

        if (Number.isSafeInteger(configuredTimeoutMs) === false || configuredTimeoutMs <= 0)
        {
            throw new ConnectionFailedError(
                entryDescription,
                `'statementTimeoutMs' must be a positive integer of milliseconds — received ${configuredTimeoutMs}`
            );
        }

        return configuredTimeoutMs;
    }

    /**
     * Feeds session-establishment SQL, so every schema name is
     * validated here and escaped at the splice site.
     */
    /**
     * The startup packet is a flat run of NUL-terminated key/value
     * C-strings, so an embedded NUL SPLITS a value and injects startup
     * parameters the operator never wrote —
     * `postgres://u@h/db%00options%00-c%20...` would smuggle an
     * `options` parameter through the database name. Every value that
     * lands in the packet (`database`, `user`, `application_name`) is
     * rejected here on BOTH resolution paths, mirroring the NUL check
     * `validateSearchPath` applies to session-establishment SQL. The
     * message names the field, never its value.
     */
    private static rejectNulInStartupField(
        fieldValue: string,
        fieldLabel: string,
        entryDescription: string
    ): string
    {
        if (fieldValue.includes("\0"))
        {
            throw new ConnectionFailedError(
                entryDescription,
                `the ${fieldLabel} contains a NUL character, which would split the NUL-terminated startup packet`
            );
        }

        return fieldValue;
    }

    private static validateSearchPath(
        configuredSearchPath: readonly string[] | null | undefined,
        entryDescription: string
    ): readonly string[] | null
    {
        if (configuredSearchPath === undefined || configuredSearchPath === null)
        {
            return null;
        }

        // A plain string would pass the checks below one character at a time,
        // then fail at connect, where the list is written into `set search_path`.
        if (Array.isArray(configuredSearchPath) === false)
        {
            throw new ConnectionFailedError(
                entryDescription,
                "'searchPath' must be a list of schema names, or null to leave the server default"
            );
        }

        if (configuredSearchPath.length === 0)
        {
            throw new ConnectionFailedError(
                entryDescription,
                "'searchPath' is an empty list — set schema names, or null to leave the server default"
            );
        }

        for (const schemaName of configuredSearchPath)
        {
            if (typeof schemaName !== "string" || schemaName.length === 0 || schemaName.includes("\0"))
            {
                throw new ConnectionFailedError(
                    entryDescription,
                    "'searchPath' entries must be non-empty schema names"
                );
            }
        }

        return configuredSearchPath;
    }

    private static escapeSearchPath(searchPath: readonly string[]): string
    {
        return searchPath
            .map((schemaName) => `"${schemaName.replaceAll(`"`, `""`)}"`)
            .join(", ");
    }
}
