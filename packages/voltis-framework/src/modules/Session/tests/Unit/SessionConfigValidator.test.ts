import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { Clock } from "#voltis/modules/DateTime/Clock";
import { FrozenClock } from "#voltis/modules/DateTime/FrozenClock";
import { resetBoundClock } from "#voltis/modules/DateTime/Internal/GlobalClockAccessor";
import { Duration } from "#voltis/modules/DateTime/Duration";
import { Instant } from "#voltis/modules/DateTime/Instant";
import type { SessionConfigShape } from "#voltis/modules/Session/Config/SessionConfig";
import { SessionConfigInvalidError } from "#voltis/modules/Session/Errors/SessionConfigInvalidError";
import { SessionConfigValidator } from "#voltis/modules/Session/Internal/SessionConfigValidator";
import { SessionValueDomain } from "#voltis/modules/Session/Internal/SessionValueDomain";
import { SessionSettings } from "#voltis/modules/Session/SessionSettings";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";

/**
 * `SessionConfigValidator` judges `config/session.ts` at boot, so a
 * mistake fails the boot naming its key rather than the first request
 * that stores a session. Every case pins the key a refusal names and a
 * phrase only that check writes, and the numeric settings are checked at
 * the edges of what their consumers can carry, not at taste limits.
 */

const FROZEN_AT: Instant = Instant.fromIso("2026-11-16T12:00:00.000Z");

/** The longest table name whose indexes still fit in the 63 bytes Postgres keeps of a name. */
const LONGEST_TABLE_NAME_BYTES: number = 42;

/** A configuration with only the required settings, which every case changes one thing about. */
function minimalConfig(overrides: Partial<Omit<SessionConfigShape, "cookie">> & { readonly cookie?: Partial<SessionConfigShape["cookie"]> } = {}): SessionConfigShape
{
    const { cookie, ...rest } = overrides;

    return { driver: "database", ...rest, cookie: { name: "user_session", ...cookie } } as SessionConfigShape;
}

/** A duration-shaped value of an exact length in milliseconds, which `Duration` itself rounds to whole units. */
function exactDuration(milliseconds: number): Duration
{
    return { hasCalendarUnits: () => false, toMilliseconds: () => milliseconds } as unknown as Duration;
}

function refusalOf(config: SessionConfigShape, isProduction: boolean = false): SessionConfigInvalidError
{
    return FailureCapture.thrown(() => SessionConfigValidator.validate(config, isProduction), SessionConfigInvalidError);
}

function expectRefused(config: SessionConfigShape, configKeyPath: string, phrase: string, isProduction: boolean = false): void
{
    const refusal = refusalOf(config, isProduction);

    expect(refusal.configKeyPath).toBe(configKeyPath);
    expect(refusal.message).toContain(phrase);
    expect(refusal.code).toBe("session-config-invalid");
}

beforeEach(() =>
{
    Clock.bind(new FrozenClock(FROZEN_AT));
});

afterEach(() =>
{
    resetBoundClock();
});

describe("SessionConfigValidator — configurations it passes", () =>
{
    test("the required settings alone pass, and every default applies", () =>
    {
        expect(() => SessionConfigValidator.validate(minimalConfig(), false)).not.toThrow();
    });

    test("every setting written out, as the shipped config/session.ts writes it, passes in production too", () =>
    {
        const full: SessionConfigShape = {
            enabled: true,
            driver: "database",
            connection: null,
            table: "sessions",
            userIdType: "bigint",
            idleTimeout: Duration.ofDays(7),
            absoluteTimeout: Duration.ofDays(30),
            activityRenewalInterval: Duration.ofMinutes(1),
            cookie: { name: "__Host-user_session", path: "/", domain: null, secure: "auto", sameSite: "lax", expireOnClose: false },
            lock: { lease: Duration.ofSeconds(30), wait: Duration.ofSeconds(10) },
            input: { neverFlashContaining: ["password"], neverFlash: ["pin"] },
            prune: { queueConnection: null },
        };

        expect(() => SessionConfigValidator.validate(full, true)).not.toThrow();
    });
});

describe("SessionConfigValidator — the store", () =>
{
    test("enabled must be a boolean", () =>
    {
        expectRefused(minimalConfig({ enabled: "yes" as unknown as boolean }), "session.enabled", "must be true or false.");
    });

    test("the driver must be database, the only store there is", () =>
    {
        expectRefused(minimalConfig({ driver: "redis" as "database" }), "session.driver", "must be 'database', the only store sessions have.");
    });

    test("the connection must be null or a non-empty name", () =>
    {
        expectRefused(minimalConfig({ connection: "" }), "session.connection", "must be null or a non-empty name.");
        expectRefused(minimalConfig({ connection: 42 as unknown as string }), "session.connection", "must be null or a non-empty name.");
    });

    test("the table name must be a plain identifier, since it is written into SQL", () =>
    {
        for (const tableName of ["1sessions", "my-sessions", "my sessions", "sessions;drop table users", "séssions", "public.sessions", ""])
        {
            expectRefused(minimalConfig({ table: tableName }), "session.table", "must be a plain identifier");
        }
    });

    test("the table name may be as long as leaves room for its indexes' names in 63 bytes, and no longer", () =>
    {
        expect(() => SessionConfigValidator.validate(minimalConfig({ table: "s".repeat(LONGEST_TABLE_NAME_BYTES) }), false)).not.toThrow();
        expectRefused(minimalConfig({ table: "s".repeat(LONGEST_TABLE_NAME_BYTES + 1) }), "session.table", `must be at most ${LONGEST_TABLE_NAME_BYTES} bytes long`);
    });

    test("the user id type must be bigint or uuid", () =>
    {
        expectRefused(minimalConfig({ userIdType: "integer" as "bigint" }), "session.userIdType", "must be 'bigint' or 'uuid'.");
    });
});

describe("SessionConfigValidator — the timeouts", () =>
{
    for (const configKey of ["idleTimeout", "absoluteTimeout"] as const)
    {
        test(`${configKey} refuses a duration with calendar units, zero, a negative one, a fraction of a millisecond and anything that is not a duration`, () =>
        {
            for (const value of [Duration.ofMonths(1), Duration.ofYears(1), Duration.ofMilliseconds(0), exactDuration(-1), exactDuration(0.5), exactDuration(Number.NaN), 86_400_000])
            {
                expectRefused(minimalConfig({ [configKey]: value as Duration }), `session.${configKey}`, "must be a Duration of a fixed length");
            }
        });

        test(`${configKey} may run up to the latest time that can be stored, and not a millisecond past it`, () =>
        {
            const longestMs = SessionValueDomain.MAXIMUM_EPOCH_MS - FROZEN_AT.toEpochMilliseconds();
            const renewal = { activityRenewalInterval: Duration.ofMinutes(1) };

            expect(() => SessionConfigValidator.validate(minimalConfig({ ...renewal, [configKey]: exactDuration(longestMs) }), false)).not.toThrow();
            expectRefused(minimalConfig({ ...renewal, [configKey]: exactDuration(longestMs + 1) }), `session.${configKey}`, "short enough that the time it ends can be stored");
        });
    }

    test("the activity renewal interval must be shorter than the idle timeout, so a session in use never expires", () =>
    {
        expectRefused(
            minimalConfig({ idleTimeout: Duration.ofMinutes(10), activityRenewalInterval: Duration.ofMinutes(10) }),
            "session.activityRenewalInterval",
            "shorter than session.idleTimeout"
        );
        expect(() => SessionConfigValidator.validate(minimalConfig({ idleTimeout: Duration.ofMinutes(10), activityRenewalInterval: exactDuration(599_999) }), false)).not.toThrow();
    });

    test("the activity renewal interval may be zero, which writes the activity on every request, and never negative or calendar-based", () =>
    {
        expect(() => SessionConfigValidator.validate(minimalConfig({ activityRenewalInterval: Duration.ofMilliseconds(0) }), false)).not.toThrow();
        expectRefused(minimalConfig({ activityRenewalInterval: exactDuration(-1) }), "session.activityRenewalInterval", "not negative");
        expectRefused(minimalConfig({ activityRenewalInterval: Duration.ofMonths(1) }), "session.activityRenewalInterval", "not months or years");
    });
});

describe("SessionConfigValidator — the lock", () =>
{
    test("the lease must be longer than zero and no longer than a timer can arm", () =>
    {
        expect(() => SessionConfigValidator.validate(minimalConfig({ lock: { lease: exactDuration(SessionValueDomain.MAXIMUM_TIMER_WINDOW_MS) } }), false)).not.toThrow();

        for (const lease of [exactDuration(0), exactDuration(SessionValueDomain.MAXIMUM_TIMER_WINDOW_MS + 1), Duration.ofMonths(1)])
        {
            expectRefused(minimalConfig({ lock: { lease } }), "session.lock.lease", "no longer than a timer can arm");
        }
    });

    test("the wait may be zero, and never negative or longer than a timer can arm", () =>
    {
        expect(() => SessionConfigValidator.validate(minimalConfig({ lock: { wait: exactDuration(0) } }), false)).not.toThrow();

        for (const wait of [exactDuration(-1), exactDuration(SessionValueDomain.MAXIMUM_TIMER_WINDOW_MS + 1)])
        {
            expectRefused(minimalConfig({ lock: { wait } }), "session.lock.wait", "not negative");
        }
    });
});

describe("SessionConfigValidator — the cookie", () =>
{
    test("the name must be one a cookie can have", () =>
    {
        for (const cookieName of ["", "user session", "user;session", "user=session", "user\tsession"])
        {
            expectRefused(minimalConfig({ cookie: { name: cookieName } }), "session.cookie.name", cookieName === "" ? "must be a non-empty cookie name." : "is not a name a cookie can have.");
        }

        expectRefused(minimalConfig({ cookie: { name: 42 as unknown as string } }), "session.cookie.name", "must be a non-empty cookie name.");
    });

    test("the path must start with '/'", () =>
    {
        for (const path of ["app", "", 42])
        {
            expectRefused(minimalConfig({ cookie: { path: path as string } }), "session.cookie.path", "must be a path starting with '/'.");
        }
    });

    test("regression: a path or a domain a Set-Cookie header cannot carry fails the boot, not the first response that carries the cookie", () =>
    {
        for (const path of ["/;Secure", "/app\r\nX-Injected: 1", "/app;Domain=evil.example"])
        {
            expectRefused(minimalConfig({ cookie: { path } }), "session.cookie.path", "holds a character a Set-Cookie header cannot carry");
        }

        for (const domain of ["example.com;x=1", "exa mple.com", "example.com\r\nX-Injected: 1"])
        {
            expectRefused(minimalConfig({ cookie: { domain } }), "session.cookie.domain", "is not a domain a Set-Cookie header can carry");
        }

        expect(refusalOf(minimalConfig({ cookie: { path: "/;Secure" } })).cause).toBeInstanceOf(Error);
    });

    test("a plain domain and a path with segments pass", () =>
    {
        expect(() => SessionConfigValidator.validate(minimalConfig({ cookie: { domain: "example.com", path: "/app/admin" } }), false)).not.toThrow();
    });

    test("the domain must be null or a non-empty name", () =>
    {
        expectRefused(minimalConfig({ cookie: { domain: "" } }), "session.cookie.domain", "must be null or a non-empty name.");
    });

    test("secure must be 'auto', true or false", () =>
    {
        expectRefused(minimalConfig({ cookie: { secure: "always" as "auto" } }), "session.cookie.secure", "must be 'auto', true or false.");
    });

    test("SameSite None is refused for the session cookie, and so is any spelling but the two offered", () =>
    {
        for (const sameSite of ["none", "None", "LAX", "Strict"])
        {
            expectRefused(minimalConfig({ cookie: { sameSite: sameSite as "lax" } }), "session.cookie.sameSite", "'none' is not offered for the session cookie.");
        }
    });

    test("expireOnClose must be a boolean", () =>
    {
        expectRefused(minimalConfig({ cookie: { expireOnClose: "true" as unknown as boolean } }), "session.cookie.expireOnClose", "must be true or false.");
    });
});

describe("SessionConfigValidator — cookie name prefixes", () =>
{
    test("a __Host- or __Secure- name with secure 'auto' outside production would be sent without Secure, so it is refused", () =>
    {
        for (const cookieName of ["__Host-user_session", "__Secure-user_session"])
        {
            expectRefused(minimalConfig({ cookie: { name: cookieName } }), "session.cookie.name", "which a browser keeps only on a Secure cookie");
            expectRefused(minimalConfig({ cookie: { name: cookieName, secure: false } }), "session.cookie.name", "which a browser keeps only on a Secure cookie", true);
        }
    });

    test("in production, or with secure true, a prefixed name passes", () =>
    {
        expect(() => SessionConfigValidator.validate(minimalConfig({ cookie: { name: "__Host-user_session" } }), true)).not.toThrow();
        expect(() => SessionConfigValidator.validate(minimalConfig({ cookie: { name: "__Secure-user_session", secure: true, domain: "example.com", path: "/app" } }), false)).not.toThrow();
    });

    test("a __Host- name refuses a domain and any path but '/'", () =>
    {
        expectRefused(minimalConfig({ cookie: { name: "__Host-user_session", domain: "example.com" } }), "session.cookie.domain", "must be null when the cookie's name starts with '__Host-'.", true);
        expectRefused(minimalConfig({ cookie: { name: "__Host-user_session", path: "/app" } }), "session.cookie.path", "must be '/' when the cookie's name starts with '__Host-'.", true);
    });
});

describe("SessionConfigValidator — input and pruning", () =>
{
    test("neverFlash must be a list of non-empty names", () =>
    {
        for (const neverFlash of ["password", ["password", ""], ["password", 5]])
        {
            expectRefused(minimalConfig({ input: { neverFlash: neverFlash as readonly string[] } }), "session.input.neverFlash", "must be a list of non-empty input names.");
        }
    });

    test("neverFlashContaining must be a list of non-empty parts of names", () =>
    {
        for (const neverFlashContaining of ["password", ["password", ""], ["password", 5]])
        {
            expectRefused(
                minimalConfig({ input: { neverFlashContaining: neverFlashContaining as readonly string[] } }),
                "session.input.neverFlashContaining",
                "must be a list of non-empty parts of input names."
            );
        }
    });

    test("the prune's queue connection must be null or a non-empty name", () =>
    {
        expectRefused(minimalConfig({ prune: { queueConnection: "" } }), "session.prune.queueConnection", "must be null or a non-empty name.");
    });
});

describe("SessionSettings — the defaults an unset setting takes", () =>
{
    test("each default is its named constant, and every duration is read in milliseconds", () =>
    {
        const settings = SessionSettings.fromConfig(minimalConfig());

        expect(settings.isEnabled).toBe(true);
        expect(settings.connectionName).toBeNull();
        expect(settings.tableName).toBe(SessionSettings.DEFAULT_TABLE_NAME);
        expect(settings.userIdType).toBe("bigint");
        expect(settings.idleTimeoutMs).toBe(7 * 24 * 60 * 60 * 1000);
        expect(settings.absoluteTimeoutMs).toBe(30 * 24 * 60 * 60 * 1000);
        expect(settings.activityRenewalIntervalMs).toBe(60 * 1000);
        expect(settings.lockLeaseMs).toBe(30 * 1000);
        expect(settings.lockWaitMs).toBe(10 * 1000);
        expect(settings.cookiePath).toBe("/");
        expect(settings.cookieDomain).toBeNull();
        expect(settings.cookieSecure).toBe("auto");
        expect(settings.cookieSameSite).toBe("lax");
        expect(settings.cookieExpiresOnClose).toBe(false);
        expect(settings.neverFlashedInputNameParts).toEqual(["password", "token"]);
        expect(settings.neverFlashedInputNames).toEqual([]);
        expect(settings.pruneQueueConnectionName).toBeNull();
    });

    test("a setting that is written out wins over its default", () =>
    {
        const settings = SessionSettings.fromConfig(minimalConfig({ idleTimeout: Duration.ofHours(2), table: "web_sessions", cookie: { name: "app_session", sameSite: "strict" } }));

        expect(settings.idleTimeoutMs).toBe(2 * 60 * 60 * 1000);
        expect(settings.tableName).toBe("web_sessions");
        expect(settings.cookieName).toBe("app_session");
        expect(settings.cookieSameSite).toBe("strict");
    });
});

describe("SessionConfigValidator and SessionSettings — the never-flash lists", () =>
{
    const NEVER_FLASH_SETTINGS = [
        ["neverFlashContaining", "session.input.neverFlashContaining", "must be a list of non-empty parts of input names."],
        ["neverFlash", "session.input.neverFlash", "must be a list of non-empty input names."],
    ] as const;

    const VALUES_THAT_ARE_NOT_A_LIST_OF_NAMES: readonly (readonly [string, unknown])[] = [
        ["null, which is not read as the default", null],
        ["an object", { password: true }],
        ["a list holding null", ["password", null]],
        ["a list holding a list", [["password"]]],
        ["a list holding true", [true]],
    ];

    for (const [settingName, configKeyPath, requirement] of NEVER_FLASH_SETTINGS)
    {
        test.each(VALUES_THAT_ARE_NOT_A_LIST_OF_NAMES)(`${settingName} as %s is refused, naming its key`, (_label, configured) =>
        {
            expectRefused(minimalConfig({ input: { [settingName]: configured as readonly string[] } }), configKeyPath, requirement);
        });
    }

    test("both lists emptied pass, and the settings keep them empty rather than putting the defaults back", () =>
    {
        const config = minimalConfig({ input: { neverFlashContaining: [], neverFlash: [] } });

        SessionConfigValidator.validate(config, true);

        const settings = SessionSettings.fromConfig(config);

        expect(settings.neverFlashedInputNameParts).toEqual([]);
        expect(settings.neverFlashedInputNames).toEqual([]);
    });

    test("an application's own lists pass and are the lists the settings hold, in place of the defaults", () =>
    {
        const config = minimalConfig({ input: { neverFlashContaining: ["secret", "Passphrase"], neverFlash: ["pin", "CVC"] } });

        SessionConfigValidator.validate(config, true);

        const settings = SessionSettings.fromConfig(config);

        expect(settings.neverFlashedInputNameParts).toEqual(["secret", "Passphrase"]);
        expect(settings.neverFlashedInputNames).toEqual(["pin", "CVC"]);
    });

    test("an input block that names neither list leaves both at their defaults", () =>
    {
        const settings = SessionSettings.fromConfig(minimalConfig({ input: {} }));

        expect(settings.neverFlashedInputNameParts).toEqual(SessionSettings.DEFAULT_NEVER_FLASHED_INPUT_NAME_PARTS);
        expect(settings.neverFlashedInputNames).toEqual([]);
    });
});
