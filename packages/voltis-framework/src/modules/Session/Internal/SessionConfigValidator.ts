import { Clock } from "@voltis/modules/DateTime/Clock";
import { Cookie } from "@voltis/modules/Http/Cookies/Cookie";
import { CookiePrefix } from "@voltis/modules/Http/Cookies/CookiePrefix";
import { CookieSameSite } from "@voltis/modules/Http/Cookies/Enums/CookieSameSite";
import { SetCookieSerializer } from "@voltis/modules/Http/Cookies/SetCookieSerializer";
import type { SessionConfigShape, SessionCookieConfig } from "@voltis/modules/Session/Config/SessionConfig";
import { SessionSchemaSql } from "@voltis/modules/Session/Drivers/Database/SessionSchemaSql";
import { SessionSameSite } from "@voltis/modules/Session/Enums/SessionSameSite";
import { SessionUserIdType } from "@voltis/modules/Session/Enums/SessionUserIdType";
import { SessionConfigInvalidError } from "@voltis/modules/Session/Errors/SessionConfigInvalidError";
import { SessionValueDomain } from "@voltis/modules/Session/Internal/SessionValueDomain";
import { SessionSettings } from "@voltis/modules/Session/SessionSettings";

/**
 * Checks the `session.*` tree at boot, so a mistake surfaces as a clear
 * `SessionConfigInvalidError` naming the exact key, never later as a
 * failure on the first request that stores a session. Whether the named
 * database connection exists, and whether the cookie jar will encrypt the
 * cookie, are checked in the module's `boot()`, which can see the other
 * modules' settings.
 */
export class SessionConfigValidator
{
    public static readonly displayName: string = "SessionConfigValidator";

    /**
     * An unquoted identifier, because the table's name is interpolated into
     * the SQL `session:install-table` runs.
     */
    private static readonly TABLE_NAME_PATTERN: RegExp = /^[A-Za-z_][A-Za-z0-9_]*$/u;

    /**
     * What leaves room for the indexes named after the table, inside the
     * longest identifier Postgres keeps whole: it truncates anything longer,
     * silently, which could leave two indexes one name.
     */
    private static readonly MAXIMUM_TABLE_NAME_BYTES: number = 63 - SessionSchemaSql.LONGEST_INDEX_SUFFIX_BYTES;

    public static validate(sessionConfig: SessionConfigShape, isProductionEnvironment: boolean): void
    {
        SessionConfigValidator.validateStore(sessionConfig);
        SessionConfigValidator.validateTimeouts(sessionConfig);
        SessionConfigValidator.validateLock(sessionConfig);
        SessionConfigValidator.validateCookie(sessionConfig.cookie, isProductionEnvironment);
        SessionConfigValidator.validateInput(sessionConfig);
        SessionConfigValidator.validatePrune(sessionConfig);
    }

    private static validateStore(sessionConfig: SessionConfigShape): void
    {
        if (sessionConfig.enabled !== undefined && typeof sessionConfig.enabled !== "boolean")
        {
            throw new SessionConfigInvalidError("session.enabled", "must be true or false.");
        }

        // TODO: a Redis driver. The driver contract has no SQL in it and
        // carries each session's deadline, so a store that expires keys by
        // itself can implement it; SessionDriverSource then builds the one
        // this setting names.
        if (sessionConfig.driver !== "database")
        {
            throw new SessionConfigInvalidError("session.driver", "must be 'database', the only store sessions have.");
        }

        SessionConfigValidator.requireNameOrNull(sessionConfig.connection, "session.connection");

        if (sessionConfig.table !== undefined)
        {
            SessionConfigValidator.validateTableName(sessionConfig.table);
        }

        if (sessionConfig.userIdType !== undefined
            && sessionConfig.userIdType !== SessionUserIdType.Bigint
            && sessionConfig.userIdType !== SessionUserIdType.Uuid)
        {
            throw new SessionConfigInvalidError("session.userIdType", "must be 'bigint' or 'uuid'.");
        }
    }

    private static validateTableName(tableName: unknown): void
    {
        if (typeof tableName !== "string" || SessionConfigValidator.TABLE_NAME_PATTERN.test(tableName) === false)
        {
            throw new SessionConfigInvalidError(
                "session.table",
                "must be a plain identifier: letters, digits and underscores, not starting with a digit."
            );
        }

        if (Buffer.byteLength(tableName, "utf8") > SessionConfigValidator.MAXIMUM_TABLE_NAME_BYTES)
        {
            throw new SessionConfigInvalidError(
                "session.table",
                `must be at most ${SessionConfigValidator.MAXIMUM_TABLE_NAME_BYTES} bytes long, so the indexes named after it fit ` +
                "in the 63 bytes Postgres keeps of a name."
            );
        }
    }

    /**
     * Both timeouts are stored as times, never armed as timers, so their
     * only upper edge is the latest time that can be stored.
     */
    private static validateTimeouts(sessionConfig: SessionConfigShape): void
    {
        const idleTimeoutMs = SessionConfigValidator.storableLifetimeOf(
            sessionConfig.idleTimeout, SessionSettings.DEFAULT_IDLE_TIMEOUT_MS, "session.idleTimeout"
        );

        SessionConfigValidator.storableLifetimeOf(
            sessionConfig.absoluteTimeout, SessionSettings.DEFAULT_ABSOLUTE_TIMEOUT_MS, "session.absoluteTimeout"
        );

        if (sessionConfig.activityRenewalInterval === undefined)
        {
            return;
        }

        const renewalIntervalMs = SessionValueDomain.fixedMillisecondsOf(sessionConfig.activityRenewalInterval);

        if (renewalIntervalMs === null || renewalIntervalMs < 0 || renewalIntervalMs >= idleTimeoutMs)
        {
            throw new SessionConfigInvalidError(
                "session.activityRenewalInterval",
                "must be a Duration of a fixed length, so not months or years, not negative, and shorter than " +
                "session.idleTimeout: a session whose activity is written less often than it expires would expire while in use."
            );
        }
    }

    private static storableLifetimeOf(value: unknown, defaultMilliseconds: number, configKeyPath: string): number
    {
        if (value === undefined)
        {
            return defaultMilliseconds;
        }

        const milliseconds = SessionValueDomain.fixedMillisecondsOf(value);

        if (milliseconds === null
            || milliseconds <= 0
            || Clock.now().toEpochMilliseconds() + milliseconds > SessionValueDomain.MAXIMUM_EPOCH_MS)
        {
            throw new SessionConfigInvalidError(
                configKeyPath,
                "must be a Duration of a fixed length, so not months or years, longer than zero, " +
                "and short enough that the time it ends can be stored."
            );
        }

        return milliseconds;
    }

    /** The lock's two durations arm timers, so they stop where a timer does. */
    private static validateLock(sessionConfig: SessionConfigShape): void
    {
        const leaseMs = sessionConfig.lock?.lease === undefined
            ? SessionSettings.DEFAULT_LOCK_LEASE_MS
            : SessionValueDomain.fixedMillisecondsOf(sessionConfig.lock.lease);

        if (leaseMs === null || leaseMs <= 0 || leaseMs > SessionValueDomain.MAXIMUM_TIMER_WINDOW_MS)
        {
            throw new SessionConfigInvalidError(
                "session.lock.lease",
                "must be a Duration of a fixed length, so not months or years, longer than zero " +
                "and no longer than a timer can arm (about 24 days)."
            );
        }

        const waitMs = sessionConfig.lock?.wait === undefined
            ? SessionSettings.DEFAULT_LOCK_WAIT_MS
            : SessionValueDomain.fixedMillisecondsOf(sessionConfig.lock.wait);

        if (waitMs === null || waitMs < 0 || waitMs > SessionValueDomain.MAXIMUM_TIMER_WINDOW_MS)
        {
            throw new SessionConfigInvalidError(
                "session.lock.wait",
                "must be a Duration of a fixed length, so not months or years, not negative " +
                "and no longer than a timer can arm (about 24 days)."
            );
        }
    }

    /**
     * The cookie is judged against the cookie jar's own rules here, because
     * the jar judges a cookie only when it is first sent: a bad name or
     * combination would otherwise be a failed response on the first request
     * that stored a session.
     */
    private static validateCookie(cookieConfig: SessionCookieConfig, isProductionEnvironment: boolean): void
    {
        SessionConfigValidator.validateCookieName(cookieConfig.name);

        if (cookieConfig.path !== undefined && (typeof cookieConfig.path !== "string" || cookieConfig.path.startsWith("/") === false))
        {
            throw new SessionConfigInvalidError("session.cookie.path", "must be a path starting with '/'.");
        }

        SessionConfigValidator.requireNameOrNull(cookieConfig.domain, "session.cookie.domain");

        if (cookieConfig.secure !== undefined && cookieConfig.secure !== "auto" && typeof cookieConfig.secure !== "boolean")
        {
            throw new SessionConfigInvalidError("session.cookie.secure", "must be 'auto', true or false.");
        }

        // TODO: offer 'none' when a front end served from another site is
        // supported (VOLT-862). Until then the CSRF middleware refuses every
        // request another site sends that would change something.
        if (cookieConfig.sameSite !== undefined
            && cookieConfig.sameSite !== SessionSameSite.Lax
            && cookieConfig.sameSite !== SessionSameSite.Strict)
        {
            throw new SessionConfigInvalidError(
                "session.cookie.sameSite",
                "must be 'lax' or 'strict'. 'none' is not offered for the session cookie."
            );
        }

        if (cookieConfig.expireOnClose !== undefined && typeof cookieConfig.expireOnClose !== "boolean")
        {
            throw new SessionConfigInvalidError("session.cookie.expireOnClose", "must be true or false.");
        }

        SessionConfigValidator.validateCookieScope(cookieConfig);
        SessionConfigValidator.validateCookiePrefix(cookieConfig, isProductionEnvironment);
    }

    /**
     * The path and the domain are written into the `Set-Cookie` header, so
     * each is put through the serializer the cookie jar writes it with: a
     * character it refuses, such as `;` or a line break, fails the boot
     * here rather than the first response that carries the cookie.
     */
    private static validateCookieScope(cookieConfig: SessionCookieConfig): void
    {
        const path = cookieConfig.path ?? SessionSettings.DEFAULT_COOKIE_PATH;
        const domain = cookieConfig.domain ?? null;
        const pathSerialization = SessionConfigValidator.serializationOf(cookieConfig.name, path, null);

        if (pathSerialization.outcome === "refused")
        {
            throw new SessionConfigInvalidError(
                "session.cookie.path",
                "holds a character a Set-Cookie header cannot carry, such as ';' or a line break.",
                { cause: pathSerialization.cause }
            );
        }

        if (domain === null)
        {
            return;
        }

        const domainSerialization = SessionConfigValidator.serializationOf(cookieConfig.name, path, domain);

        if (domainSerialization.outcome === "refused")
        {
            throw new SessionConfigInvalidError(
                "session.cookie.domain",
                "is not a domain a Set-Cookie header can carry: it holds a character such as ';', a space or a line break.",
                { cause: domainSerialization.cause }
            );
        }
    }

    /** Whether the serializer writes a cookie with this scope, and why not when it refuses. */
    private static serializationOf(
        cookieName: string,
        path: string,
        domain: string | null
    ): { readonly outcome: "serialized" } | { readonly outcome: "refused"; readonly cause: unknown }
    {
        try
        {
            SetCookieSerializer.serialize(cookieName, "", {
                path: path,
                domain: domain ?? undefined,
                expires: undefined,
                maxAge: undefined,
                secure: true,
                httpOnly: true,
                sameSite: CookieSameSite.Lax,
                partitioned: false,
            });

            return { outcome: "serialized" };
        }
        catch (serializationRefusal)
        {
            return { outcome: "refused", cause: serializationRefusal };
        }
    }

    private static validateCookieName(cookieName: unknown): void
    {
        if (typeof cookieName !== "string" || cookieName === "")
        {
            throw new SessionConfigInvalidError("session.cookie.name", "must be a non-empty cookie name.");
        }

        try
        {
            Cookie.create(cookieName, "");
        }
        catch (cookieNameRefusal)
        {
            throw new SessionConfigInvalidError(
                "session.cookie.name",
                "is not a name a cookie can have.",
                { cause: cookieNameRefusal }
            );
        }
    }

    /**
     * A `__Host-` or `__Secure-` name is only kept by a browser when the
     * cookie is `Secure`, and a `__Host-` one also needs the path `/` and no
     * domain.
     */
    private static validateCookiePrefix(cookieConfig: SessionCookieConfig, isProductionEnvironment: boolean): void
    {
        if (CookiePrefix.requiresSecure(cookieConfig.name) === false)
        {
            return;
        }

        const secure = cookieConfig.secure ?? "auto";

        if (secure === false || (secure === "auto" && isProductionEnvironment === false))
        {
            throw new SessionConfigInvalidError(
                "session.cookie.name",
                `starts with '${CookiePrefix.HOST}' or '${CookiePrefix.SECURE}', which a browser keeps only on a Secure cookie, ` +
                "but session.cookie.secure would send it without Secure on a plain HTTP request. " +
                "Set session.cookie.secure to true, or use a name without the prefix outside production."
            );
        }

        if (CookiePrefix.isHostScoped(cookieConfig.name) === false)
        {
            return;
        }

        if ((cookieConfig.domain ?? null) !== null)
        {
            throw new SessionConfigInvalidError(
                "session.cookie.domain",
                `must be null when the cookie's name starts with '${CookiePrefix.HOST}'.`
            );
        }

        if ((cookieConfig.path ?? SessionSettings.DEFAULT_COOKIE_PATH) !== "/")
        {
            throw new SessionConfigInvalidError(
                "session.cookie.path",
                `must be '/' when the cookie's name starts with '${CookiePrefix.HOST}'.`
            );
        }
    }

    private static validateInput(sessionConfig: SessionConfigShape): void
    {
        SessionConfigValidator.requireInputNameList(
            sessionConfig.input?.neverFlashContaining,
            "session.input.neverFlashContaining",
            "must be a list of non-empty parts of input names."
        );
        SessionConfigValidator.requireInputNameList(
            sessionConfig.input?.neverFlash,
            "session.input.neverFlash",
            "must be a list of non-empty input names."
        );
    }

    /** Refuses a never-flash list that is set and is not a list of non-empty text. */
    private static requireInputNameList(configured: unknown, settingKey: string, requirement: string): void
    {
        if (configured === undefined)
        {
            return;
        }

        if (Array.isArray(configured) === false || configured.some((entry) => typeof entry !== "string" || entry === ""))
        {
            throw new SessionConfigInvalidError(settingKey, requirement);
        }
    }

    private static validatePrune(sessionConfig: SessionConfigShape): void
    {
        SessionConfigValidator.requireNameOrNull(sessionConfig.prune?.queueConnection, "session.prune.queueConnection");
    }

    private static requireNameOrNull(value: unknown, configKeyPath: string): void
    {
        if (value === undefined || value === null)
        {
            return;
        }

        if (typeof value !== "string" || value === "")
        {
            throw new SessionConfigInvalidError(configKeyPath, "must be null or a non-empty name.");
        }
    }
}
