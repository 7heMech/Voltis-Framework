import type { SessionConfigShape } from "#voltis/modules/Session/Config/SessionConfig";
import { SessionSameSite } from "#voltis/modules/Session/Enums/SessionSameSite";
import { SessionUserIdType } from "#voltis/modules/Session/Enums/SessionUserIdType";
import { SessionValueDomain } from "#voltis/modules/Session/Internal/SessionValueDomain";

/**
 * The session's settings as the module reads them: `config/session.ts`
 * with each optional setting's default applied, and every duration as
 * milliseconds. Built once per boot from a tree the validator has passed.
 */
export class SessionSettings
{
    public static readonly displayName: string = "SessionSettings";

    public static readonly DEFAULT_TABLE_NAME: string = "sessions";

    public static readonly DEFAULT_IDLE_TIMEOUT_MS: number = 7 * 24 * 60 * 60 * 1000;

    public static readonly DEFAULT_ABSOLUTE_TIMEOUT_MS: number = 30 * 24 * 60 * 60 * 1000;

    public static readonly DEFAULT_ACTIVITY_RENEWAL_INTERVAL_MS: number = 60 * 1000;

    public static readonly DEFAULT_LOCK_LEASE_MS: number = 30 * 1000;

    public static readonly DEFAULT_LOCK_WAIT_MS: number = 10 * 1000;

    public static readonly DEFAULT_COOKIE_PATH: string = "/";

    /**
     * An input whose name contains one of these is not flashed for the
     * next request: `newPassword` and `reset_token` as much as `password`
     * and `token`.
     */
    public static readonly DEFAULT_NEVER_FLASHED_INPUT_NAME_PARTS: readonly string[] = [
        "password",
        "token",
    ];

    /** No input is left out by its whole name until an application names one. */
    public static readonly DEFAULT_NEVER_FLASHED_INPUT_NAMES: readonly string[] = [];

    public readonly isEnabled: boolean;

    /** The database connection the table is on, or `null` for the default one. */
    public readonly connectionName: string | null;

    public readonly tableName: string;

    public readonly userIdType: SessionUserIdType;

    public readonly idleTimeoutMs: number;

    public readonly absoluteTimeoutMs: number;

    public readonly activityRenewalIntervalMs: number;

    public readonly cookieName: string;

    public readonly cookiePath: string;

    /** `null` sends the cookie to the host that set it and no other. */
    public readonly cookieDomain: string | null;

    public readonly cookieSecure: "auto" | boolean;

    public readonly cookieSameSite: SessionSameSite;

    public readonly cookieExpiresOnClose: boolean;

    public readonly lockLeaseMs: number;

    public readonly lockWaitMs: number;

    /** `flashInput()` leaves out an input whose name contains one of these. */
    public readonly neverFlashedInputNameParts: readonly string[];

    /** `flashInput()` leaves out an input whose whole name is one of these. */
    public readonly neverFlashedInputNames: readonly string[];

    /** The queue connection the prune runs on, or `null` for the default one. */
    public readonly pruneQueueConnectionName: string | null;

    private constructor(sessionConfig: SessionConfigShape)
    {
        this.isEnabled = sessionConfig.enabled ?? true;
        this.connectionName = sessionConfig.connection ?? null;
        this.tableName = sessionConfig.table ?? SessionSettings.DEFAULT_TABLE_NAME;
        this.userIdType = sessionConfig.userIdType ?? SessionUserIdType.Bigint;
        this.idleTimeoutMs = SessionSettings.millisecondsOf(sessionConfig.idleTimeout, SessionSettings.DEFAULT_IDLE_TIMEOUT_MS);
        this.absoluteTimeoutMs = SessionSettings.millisecondsOf(
            sessionConfig.absoluteTimeout, SessionSettings.DEFAULT_ABSOLUTE_TIMEOUT_MS
        );
        this.activityRenewalIntervalMs = SessionSettings.millisecondsOf(
            sessionConfig.activityRenewalInterval, SessionSettings.DEFAULT_ACTIVITY_RENEWAL_INTERVAL_MS
        );
        this.cookieName = sessionConfig.cookie.name;
        this.cookiePath = sessionConfig.cookie.path ?? SessionSettings.DEFAULT_COOKIE_PATH;
        this.cookieDomain = sessionConfig.cookie.domain ?? null;
        this.cookieSecure = sessionConfig.cookie.secure ?? "auto";
        this.cookieSameSite = sessionConfig.cookie.sameSite ?? SessionSameSite.Lax;
        this.cookieExpiresOnClose = sessionConfig.cookie.expireOnClose ?? false;
        this.lockLeaseMs = SessionSettings.millisecondsOf(sessionConfig.lock?.lease, SessionSettings.DEFAULT_LOCK_LEASE_MS);
        this.lockWaitMs = SessionSettings.millisecondsOf(sessionConfig.lock?.wait, SessionSettings.DEFAULT_LOCK_WAIT_MS);
        this.neverFlashedInputNameParts = sessionConfig.input?.neverFlashContaining
            ?? SessionSettings.DEFAULT_NEVER_FLASHED_INPUT_NAME_PARTS;
        this.neverFlashedInputNames = sessionConfig.input?.neverFlash ?? SessionSettings.DEFAULT_NEVER_FLASHED_INPUT_NAMES;
        this.pruneQueueConnectionName = sessionConfig.prune?.queueConnection ?? null;
    }

    /** Builds the settings from a `session.*` tree `SessionConfigValidator` has passed. */
    public static fromConfig(sessionConfig: SessionConfigShape): SessionSettings
    {
        return new SessionSettings(sessionConfig);
    }

    private static millisecondsOf(duration: unknown, defaultMilliseconds: number): number
    {
        if (duration === undefined)
        {
            return defaultMilliseconds;
        }

        return SessionValueDomain.fixedMillisecondsOf(duration) ?? defaultMilliseconds;
    }
}
