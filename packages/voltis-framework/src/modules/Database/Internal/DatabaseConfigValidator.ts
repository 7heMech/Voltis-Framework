import { AfterCommitHookFailureMode } from "@voltis/modules/Database/Types/AfterCommitHookFailureMode";
import { BootCheckMode } from "@voltis/modules/Database/Types/BootCheckMode";
import { ConnectionSideConfigMerger } from "@voltis/modules/Database/Internal/ConnectionSideConfigMerger";
import { CursorProtection } from "@voltis/modules/Database/Types/CursorProtection";
import { DatabaseConfigInvalidError } from "@voltis/modules/Database/Errors/DatabaseConfigInvalidError";
import { PostgresDialect } from "@voltis/modules/Database/Sql/PostgresDialect";
import { SessionResetMode } from "@voltis/modules/Database/Types/SessionResetMode";
import { SslMode } from "@voltis/modules/Database/Types/SslMode";
import type {
    CertificateSource,
    ConnectionSideConfig,
    DatabaseConfigShape,
    DatabaseConnectionConfig,
    DatabaseSslConfig,
} from "@voltis/modules/Database/Config/DatabaseConfig";
import { ConnectionSide } from "@voltis/modules/Database/Types/ConnectionSide";
import type { DatabaseDriver } from "@voltis/modules/Database/Drivers/DatabaseDriver";

/**
 * Structural validation of the `database.*` tree, run once at boot so
 * a config mistake surfaces as a clear `DatabaseConfigInvalidError`
 * naming the offending key — never later as an opaque failure at
 * first query time. Reachability is deliberately NOT checked here:
 * shape is code (always loud); liveness is environment (`bootCheck`).
 *
 * Beyond the shape checks, every configured side is DRY-RUN through
 * the driver's target resolution — a pure computation that opens no
 * socket — so malformed URLs, out-of-range ports, bad
 * `statementTimeoutMs` values, and unusable `searchPath` entries also
 * fail at boot rather than on the first physical connection.
 */
export class DatabaseConfigValidator
{
    /**
     * The JavaScript timer ceiling: a `setTimeout` delay above
     * 2^31 - 1 milliseconds overflows and fires at once, so a
     * client-side window past it would be a silent zero. The same
     * number as the engine's timeout-setting ceiling, for a different
     * reason — this one bounds the stream watchdog's timer, not a
     * server setting.
     */
    private static readonly MAXIMUM_TIMER_DELAY_MS = 2_147_483_647;

    public static validate(databaseConfig: DatabaseConfigShape, driver: DatabaseDriver, fallbackApplicationName: string): void
    {
        const configuredConnectionNames = Object.keys(databaseConfig.connections);

        DatabaseConfigValidator.validateDefault(databaseConfig, configuredConnectionNames);
        DatabaseConfigValidator.validateBootCheck(databaseConfig);
        DatabaseConfigValidator.validateLogging(databaseConfig);
        DatabaseConfigValidator.validateTransactions(databaseConfig);
        DatabaseConfigValidator.validateAnnotations(databaseConfig);
        DatabaseConfigValidator.validateStreaming(databaseConfig);
        DatabaseConfigValidator.validatePagination(databaseConfig);

        for (const connectionName of configuredConnectionNames)
        {
            const entry = databaseConfig.connections[connectionName];
            const entryKeyPath = `database.connections.${connectionName}`;

            DatabaseConfigValidator.validateConnectionEntry(entry, entryKeyPath);

            for (const side of ConnectionSideConfigMerger.configuredSides(entry))
            {
                DatabaseConfigValidator.validateMergedPool(entry, side, entryKeyPath);

                // The dry run: pure target resolution, no socket. The
                // driver's own errors already name the entry and problem.
                driver.resolveTarget({
                    connectionName,
                    side,
                    configuration: ConnectionSideConfigMerger.mergeForSide(entry, side),
                    fallbackApplicationName,
                });
            }
        }
    }

    private static validateDefault(databaseConfig: DatabaseConfigShape, configuredConnectionNames: readonly string[]): void
    {
        const defaultConnectionName = databaseConfig.default;

        if (defaultConnectionName === null)
        {
            return;
        }

        if (typeof defaultConnectionName !== "string" || defaultConnectionName.length === 0)
        {
            throw new DatabaseConfigInvalidError(
                "database.default",
                "set a configured connection name, or null for an app with no database."
            );
        }

        if (configuredConnectionNames.includes(defaultConnectionName) === false)
        {
            throw new DatabaseConfigInvalidError(
                "database.default",
                `it names '${defaultConnectionName}', but the configured connections are: ` +
                `${configuredConnectionNames.length === 0 ? "(none)" : configuredConnectionNames.join(", ")}.`
            );
        }
    }

    private static validateBootCheck(databaseConfig: DatabaseConfigShape): void
    {
        const legalModes = Object.values(BootCheckMode);

        if (legalModes.includes(databaseConfig.bootCheck) === false)
        {
            throw new DatabaseConfigInvalidError(
                "database.bootCheck",
                `received '${String(databaseConfig.bootCheck)}' — use "off", "warn" or "require".`
            );
        }

        if (databaseConfig.bootCheckTimeoutMs !== undefined)
        {
            DatabaseConfigValidator.requirePositiveSafeInteger(
                databaseConfig.bootCheckTimeoutMs,
                "database.bootCheckTimeoutMs"
            );
        }

        // Zero is legal — an immediate force-close at shutdown is a
        // valid (if brutal) drain policy. The cross-namespace check
        // against `app.shutdown.timeoutMs` runs in the module's boot()
        // hook, where the fully-merged config tree is available.
        if (databaseConfig.shutdownDrainGraceMs !== undefined)
        {
            DatabaseConfigValidator.requireNonNegativeSafeInteger(
                databaseConfig.shutdownDrainGraceMs,
                "database.shutdownDrainGraceMs"
            );
        }
    }

    private static validateLogging(databaseConfig: DatabaseConfigShape): void
    {
        if (databaseConfig.logging === undefined)
        {
            return;
        }

        // A null (or any non-object) block fails here with the key
        // path — never as a TypeError reading keys off null.
        DatabaseConfigValidator.requirePlainObjectBlock(databaseConfig.logging, "database.logging");

        // Each key gets its own guard — an omitted or null (off)
        // slowQueryMs must not skip validating its siblings; the block
        // is usable one key at a time.
        if (databaseConfig.logging.slowQueryMs !== undefined && databaseConfig.logging.slowQueryMs !== null)
        {
            DatabaseConfigValidator.requirePositiveSafeInteger(
                databaseConfig.logging.slowQueryMs,
                "database.logging.slowQueryMs"
            );
        }

        if (databaseConfig.logging.slowTransactionMs !== undefined && databaseConfig.logging.slowTransactionMs !== null)
        {
            DatabaseConfigValidator.requirePositiveSafeInteger(
                databaseConfig.logging.slowTransactionMs,
                "database.logging.slowTransactionMs"
            );
        }
    }

    private static validateTransactions(databaseConfig: DatabaseConfigShape): void
    {
        const transactionsConfig = databaseConfig.transactions;

        if (transactionsConfig === undefined)
        {
            return;
        }

        DatabaseConfigValidator.requirePlainObjectBlock(transactionsConfig, "database.transactions");

        // Zero is legal — retry deliberately off.
        if (transactionsConfig.defaultRetries !== undefined)
        {
            DatabaseConfigValidator.requireNonNegativeSafeInteger(
                transactionsConfig.defaultRetries,
                "database.transactions.defaultRetries"
            );
        }

        // A config-level 0 would be a second spelling of null-off, so
        // the domain here is positive-or-null; the PER-CALL option
        // keeps 0 as Postgres's "disabled for this transaction". The
        // upper bound is the engine's: timeout settings are 32-bit,
        // so a larger value would only fail later, at the server.
        if (transactionsConfig.idleInTransactionTimeoutMs !== undefined && transactionsConfig.idleInTransactionTimeoutMs !== null)
        {
            DatabaseConfigValidator.requirePositiveSafeInteger(
                transactionsConfig.idleInTransactionTimeoutMs,
                "database.transactions.idleInTransactionTimeoutMs"
            );

            if (transactionsConfig.idleInTransactionTimeoutMs > PostgresDialect.MAXIMUM_TIMEOUT_SETTING_MS)
            {
                throw new DatabaseConfigInvalidError(
                    "database.transactions.idleInTransactionTimeoutMs",
                    `received ${transactionsConfig.idleInTransactionTimeoutMs} — the engine's timeout ` +
                    `settings are 32-bit values, so the maximum is ${PostgresDialect.MAXIMUM_TIMEOUT_SETTING_MS}.`
                );
            }
        }

        if (
            transactionsConfig.afterCommitHookFailure !== undefined
            && Object.values(AfterCommitHookFailureMode).includes(transactionsConfig.afterCommitHookFailure) === false
        )
        {
            throw new DatabaseConfigInvalidError(
                "database.transactions.afterCommitHookFailure",
                `received '${String(transactionsConfig.afterCommitHookFailure)}' — use "log" or "throw".`
            );
        }
    }

    private static validateAnnotations(databaseConfig: DatabaseConfigShape): void
    {
        const annotationsConfig = databaseConfig.annotations;

        if (annotationsConfig === undefined)
        {
            return;
        }

        DatabaseConfigValidator.requirePlainObjectBlock(annotationsConfig, "database.annotations");

        if (annotationsConfig.enabled !== undefined && typeof annotationsConfig.enabled !== "boolean")
        {
            throw new DatabaseConfigInvalidError(
                "database.annotations.enabled",
                `it must be a boolean — received ${String(annotationsConfig.enabled)}.`
            );
        }
    }

    private static validateStreaming(databaseConfig: DatabaseConfigShape): void
    {
        const streamingConfig = databaseConfig.streaming;

        if (streamingConfig === undefined)
        {
            return;
        }

        DatabaseConfigValidator.requirePlainObjectBlock(streamingConfig, "database.streaming");

        // Positive-or-null, as the transactions block's timeout is: a
        // config-level 0 would be a second spelling of null-off. The
        // upper bound is the client's, not the engine's — the window
        // is a JavaScript timer inside the stream object.
        if (streamingConfig.idleTimeoutMs !== undefined && streamingConfig.idleTimeoutMs !== null)
        {
            DatabaseConfigValidator.requirePositiveSafeInteger(
                streamingConfig.idleTimeoutMs,
                "database.streaming.idleTimeoutMs"
            );

            if (streamingConfig.idleTimeoutMs > DatabaseConfigValidator.MAXIMUM_TIMER_DELAY_MS)
            {
                throw new DatabaseConfigInvalidError(
                    "database.streaming.idleTimeoutMs",
                    `received ${streamingConfig.idleTimeoutMs} — the window is a JavaScript timer, whose ` +
                    `delay ceiling is ${DatabaseConfigValidator.MAXIMUM_TIMER_DELAY_MS}; a longer delay would fire at once.`
                );
            }
        }
    }

    private static validatePagination(databaseConfig: DatabaseConfigShape): void
    {
        const paginationConfig = databaseConfig.pagination;

        if (paginationConfig === undefined)
        {
            return;
        }

        DatabaseConfigValidator.requirePlainObjectBlock(paginationConfig, "database.pagination");

        if (
            paginationConfig.cursor !== undefined
            && Object.values(CursorProtection).includes(paginationConfig.cursor) === false
        )
        {
            throw new DatabaseConfigInvalidError(
                "database.pagination.cursor",
                `received '${String(paginationConfig.cursor)}' — use "encrypted", "signed" or "plain".`
            );
        }
    }

    private static validateConnectionEntry(entry: DatabaseConnectionConfig, entryKeyPath: string): void
    {
        if (typeof entry !== "object" || entry === null)
        {
            throw new DatabaseConfigInvalidError(entryKeyPath, "each connection entry must be an object.");
        }

        if (entry.driver !== "postgres")
        {
            throw new DatabaseConfigInvalidError(
                `${entryKeyPath}.driver`,
                `received '${String(entry.driver)}' — 'postgres' is the only supported driver.`
            );
        }

        if (entry.sticky !== undefined && typeof entry.sticky !== "boolean")
        {
            throw new DatabaseConfigInvalidError(`${entryKeyPath}.sticky`, "it must be a boolean.");
        }

        // The pool block's SHAPE is guarded here, before the per-side
        // merge reads it — `pool: null` would otherwise surface as a
        // bare TypeError inside the merger, and `pool: 10` would
        // silently discard the operator's sizing (spreading a number
        // yields no keys).
        if (entry.pool !== undefined)
        {
            DatabaseConfigValidator.requirePlainObjectBlock(entry.pool, `${entryKeyPath}.pool`);
        }

        DatabaseConfigValidator.validateSideOverrides(entry.read, `${entryKeyPath}.read`);
        DatabaseConfigValidator.validateSideOverrides(entry.write, `${entryKeyPath}.write`);
        DatabaseConfigValidator.validateReadHosts(entry, entryKeyPath);
        DatabaseConfigValidator.validateSideIdentityAgainstUrl(entry, entryKeyPath);
        DatabaseConfigValidator.validateSsl(entry.ssl, `${entryKeyPath}.ssl`);
        DatabaseConfigValidator.validateSsl(entry.read?.ssl, `${entryKeyPath}.read.ssl`);
        DatabaseConfigValidator.validateSsl(entry.write?.ssl, `${entryKeyPath}.write.ssl`);
    }

    /**
     * A `url` wins WHOLE target resolution for the identity fields
     * (`host`, `port`, `database`, `username`, `password`), so an
     * identity override DECLARED ON A SIDE whose merged view still
     * resolves from a url is a defeated intent: the operator asked for
     * a per-side target and would silently get the url's instead.
     * Rejected per side, per field, naming the sanctioned fixes.
     *
     * Deliberately SIDE-only: entry-level `url` beside entry-level
     * discrete fields stays legal — that is the template's documented
     * fallback pattern (`url: env('DB_URL', null)` above discrete
     * fields: the url wins when set, the discrete fields serve when it
     * is not). A side override has no such dual role — a side exists
     * only to differ, and `url: null` on the side is the sanctioned
     * way to make its discrete overrides count.
     */
    private static validateSideIdentityAgainstUrl(entry: DatabaseConnectionConfig, entryKeyPath: string): void
    {
        const declaredSides: ReadonlyArray<{ readonly side: ConnectionSide; readonly sideName: "read" | "write" }> = [
            { side: ConnectionSide.Read, sideName: "read" },
            { side: ConnectionSide.Write, sideName: "write" },
        ];

        for (const { side, sideName } of declaredSides)
        {
            const sideLiteral = entry[sideName];

            if (sideLiteral === undefined)
            {
                continue;
            }

            const mergedUrl = ConnectionSideConfigMerger.mergeForSide(entry, side).url;

            if (typeof mergedUrl !== "string" || mergedUrl.length === 0)
            {
                continue;
            }

            for (const identityFieldName of ["host", "port", "database", "username", "password"] as const)
            {
                if (sideLiteral[identityFieldName] !== undefined)
                {
                    throw new DatabaseConfigInvalidError(
                        `${entryKeyPath}.${sideName}.${identityFieldName}`,
                        `a '${identityFieldName}' override on the ${sideName} side is discarded when the side ` +
                        `resolves from a 'url' — the url wins target resolution. Keep the url and drop the ` +
                        `override, or resolve this side from discrete fields by clearing the url ` +
                        `(${sideName}: { url: null, ... }).`
                    );
                }
            }
        }
    }

    private static validateSideOverrides(sideOverrides: ConnectionSideConfig | undefined, sideKeyPath: string): void
    {
        if (sideOverrides === undefined)
        {
            return;
        }

        if (typeof sideOverrides !== "object" || sideOverrides === null)
        {
            throw new DatabaseConfigInvalidError(sideKeyPath, "a side must be an object of overrides.");
        }

        if (Object.keys(sideOverrides).length === 0)
        {
            throw new DatabaseConfigInvalidError(
                sideKeyPath,
                "an empty side declares nothing — set at least one override, or omit the side."
            );
        }

        if (sideOverrides.pool !== undefined)
        {
            DatabaseConfigValidator.requirePlainObjectBlock(sideOverrides.pool, `${sideKeyPath}.pool`);
        }
    }

    /**
     * A present config block must be a PLAIN object. `null` (an easy
     * "disable this" guess) and arrays both satisfy
     * `typeof === "object"`, and past this gate they surface as a
     * bare TypeError or as silently dropped keys — never as a named
     * config error on the block's own path.
     */
    private static requirePlainObjectBlock(blockValue: unknown, keyPath: string): void
    {
        if (typeof blockValue !== "object" || blockValue === null || Array.isArray(blockValue))
        {
            throw new DatabaseConfigInvalidError(keyPath, "when present, it must be a plain object.");
        }
    }

    private static validateReadHosts(entry: DatabaseConnectionConfig, entryKeyPath: string): void
    {
        const replicaHosts = entry.read?.hosts;

        if (replicaHosts === undefined)
        {
            return;
        }

        const hostsKeyPath = `${entryKeyPath}.read.hosts`;

        if (Array.isArray(replicaHosts) === false || replicaHosts.length === 0)
        {
            throw new DatabaseConfigInvalidError(hostsKeyPath, "set a non-empty list of replica hosts, or omit it.");
        }

        for (const replicaHost of replicaHosts)
        {
            if (typeof replicaHost !== "string" || replicaHost.length === 0)
            {
                throw new DatabaseConfigInvalidError(hostsKeyPath, "every replica host must be a non-empty string.");
            }
        }

        // A `url` wins WHOLE target resolution wherever the MERGED side
        // carries one — and a base-level `url` survives the read-side
        // merge. Judging only the side's own literal let the template's
        // easy mistake through: `url: env('DB_URL')` at the base plus
        // `read: { hosts: [...] }` validated clean while every read
        // silently resolved to the url's host and the replicas were
        // never contacted. The combination is judged exactly where the
        // resolver will read it: on the merged read side.
        const mergedReadUrl = ConnectionSideConfigMerger.mergeForSide(entry, ConnectionSide.Read).url;

        if (typeof mergedReadUrl === "string" && mergedReadUrl.length > 0)
        {
            throw new DatabaseConfigInvalidError(
                hostsKeyPath,
                "replica hosts cannot combine with a connection 'url' — the url wins target resolution, " +
                "so the replicas would never be contacted. Drop the entry-level 'url', or clear it for " +
                "reads with read: { url: null, hosts: [...] }."
            );
        }

        if (entry.read?.host !== undefined)
        {
            throw new DatabaseConfigInvalidError(
                hostsKeyPath,
                "replica hosts replace 'host' — set one or the other on the read side."
            );
        }
    }

    private static validateSsl(sslConfiguration: DatabaseSslConfig | false | undefined, sslKeyPath: string): void
    {
        if (sslConfiguration === undefined || sslConfiguration === false)
        {
            return;
        }

        if (typeof sslConfiguration !== "object" || sslConfiguration === null)
        {
            throw new DatabaseConfigInvalidError(sslKeyPath, "set false for plaintext, or an object with a 'mode'.");
        }

        const legalModes = Object.values(SslMode);

        if (legalModes.includes(sslConfiguration.mode) === false)
        {
            throw new DatabaseConfigInvalidError(
                `${sslKeyPath}.mode`,
                `received '${String(sslConfiguration.mode)}' — use disable, require, verify-ca or verify-full.`
            );
        }

        DatabaseConfigValidator.validateCertificateSource(sslConfiguration.ca, `${sslKeyPath}.ca`);
        DatabaseConfigValidator.validateCertificateSource(sslConfiguration.cert, `${sslKeyPath}.cert`);
        DatabaseConfigValidator.validateCertificateSource(sslConfiguration.key, `${sslKeyPath}.key`);

        // Mutual TLS travels as a pair. Failing the boot here — rather
        // than at the first physical connection — means a half-configured
        // client certificate can never boot clean under bootCheck 'off'
        // and then fail at the first query. The TLS mapper re-checks at
        // connect time as defence in depth.
        if ((sslConfiguration.cert === undefined) !== (sslConfiguration.key === undefined))
        {
            throw new DatabaseConfigInvalidError(
                sslKeyPath,
                "a client certificate and its key enable mutual TLS together — set both 'cert' and 'key', or neither."
            );
        }
    }

    private static validateCertificateSource(source: CertificateSource | undefined, sourceKeyPath: string): void
    {
        if (source === undefined)
        {
            return;
        }

        if (typeof source !== "object" || source === null)
        {
            throw new DatabaseConfigInvalidError(sourceKeyPath, "certificate material is { path: ... } or { pem: ... }.");
        }

        const hasPath = "path" in source && typeof source.path === "string" && source.path.length > 0;
        const hasPem = "pem" in source && typeof (source as { pem?: unknown }).pem === "string"
            && (source as { pem: string }).pem.length > 0;

        if (hasPath === hasPem)
        {
            throw new DatabaseConfigInvalidError(
                sourceKeyPath,
                "set exactly one of 'path' (a file path) or 'pem' (inline PEM text), non-empty."
            );
        }
    }

    /**
     * The merged pool numbers each side will actually run with —
     * validated post-merge so a side override cannot smuggle in a
     * value the entry-level check never saw.
     */
    private static validateMergedPool(entry: DatabaseConnectionConfig, side: ConnectionSide, entryKeyPath: string): void
    {
        const resolvedPool = ConnectionSideConfigMerger.resolvePoolConfig(entry, side);
        const poolKeyPath = `${entryKeyPath}.pool (${side} side)`;

        DatabaseConfigValidator.requireNonNegativeSafeInteger(resolvedPool.min, `${poolKeyPath}.min`);
        DatabaseConfigValidator.requirePositiveSafeInteger(resolvedPool.max, `${poolKeyPath}.max`);
        DatabaseConfigValidator.requirePositiveSafeInteger(resolvedPool.acquireTimeoutMs, `${poolKeyPath}.acquireTimeoutMs`);
        DatabaseConfigValidator.requireNonNegativeSafeInteger(resolvedPool.idleTimeoutSeconds, `${poolKeyPath}.idleTimeoutSeconds`);
        DatabaseConfigValidator.requirePositiveSafeInteger(resolvedPool.maxLifetimeSeconds, `${poolKeyPath}.maxLifetimeSeconds`);
        DatabaseConfigValidator.requireNonNegativeSafeInteger(
            resolvedPool.validatePingAfterIdleSeconds,
            `${poolKeyPath}.validatePingAfterIdleSeconds`
        );

        if (resolvedPool.min > resolvedPool.max)
        {
            throw new DatabaseConfigInvalidError(
                poolKeyPath,
                `min (${resolvedPool.min}) cannot exceed max (${resolvedPool.max}).`
            );
        }

        if (Object.values(SessionResetMode).includes(resolvedPool.resetSessionOnRelease) === false)
        {
            throw new DatabaseConfigInvalidError(
                `${poolKeyPath}.resetSessionOnRelease`,
                `received '${String(resolvedPool.resetSessionOnRelease)}' — use "auto", "always" or "off".`
            );
        }
    }

    private static requirePositiveSafeInteger(value: number, keyPath: string): void
    {
        if (Number.isSafeInteger(value) === false || value <= 0)
        {
            throw new DatabaseConfigInvalidError(keyPath, `it must be a positive integer — received ${String(value)}.`);
        }
    }

    private static requireNonNegativeSafeInteger(value: number, keyPath: string): void
    {
        if (Number.isSafeInteger(value) === false || value < 0)
        {
            throw new DatabaseConfigInvalidError(keyPath, `it must be a non-negative integer — received ${String(value)}.`);
        }
    }
}
