import Bowser from "bowser";

import { hasGlobalLogger } from "@voltis/modules/Logging/GlobalLoggerAccessor";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { SessionDeviceType } from "@voltis/modules/Session/Enums/SessionDeviceType";
import type { SessionDevice } from "@voltis/modules/Session/Types/SessionDevice";
import type { UserAgentReading } from "@voltis/modules/Session/Types/UserAgentReading";

/**
 * Reads a `SessionDevice` out of a user agent.
 *
 * This is the one file that imports the parsing library, and nothing of
 * the library leaves it: what it returns is Voltis's own type, so the
 * library can be replaced without touching application code.
 *
 * What the library returns is text taken from a request header, so each
 * field is kept only when it reads as that field, and bounded. Anything
 * else is `null`.
 */
export class UserAgentDescriber
{
    public static readonly displayName: string = "UserAgentDescriber";

    /** A browser's or an operating system's name: short, and letters, digits and a few separators. */
    private static readonly NAME_PATTERN: RegExp = /^[A-Za-z0-9][A-Za-z0-9 ._+!-]{0,63}$/u;

    private static readonly VERSION_PATTERN: RegExp = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/u;

    /**
     * Windows is the one operating system whose version the library writes
     * with a space, as Windows names itself in a user agent: `NT 10.0`.
     */
    private static readonly WINDOWS_VERSION_PATTERN: RegExp = /^NT [0-9]{1,3}(\.[0-9]{1,3}){0,2}$/u;

    private static readonly WINDOWS_NAME: string = "Windows";

    /** The library's platform types, as this module names them. Anything else is not a type. */
    private static readonly DEVICE_TYPES_BY_PLATFORM: Readonly<Record<string, SessionDeviceType>> = {
        desktop: SessionDeviceType.Desktop,
        mobile: SessionDeviceType.Mobile,
        tablet: SessionDeviceType.Tablet,
        tv: SessionDeviceType.Tv,
        bot: SessionDeviceType.Bot,
    };

    /**
     * The bots the library names that crawl or act for an AI system, in
     * lower case. A bot it names that is not listed here is a plain `bot`.
     */
    private static readonly AI_AGENT_NAMES: readonly string[] = [
        "gptbot",
        "chatgpt-user",
        "oai-searchbot",
        "claudebot",
        "perplexitybot",
        "perplexity-user",
        "youbot",
        "meta-externalagent",
        "meta-externalfetcher",
        "meta-webindexer",
    ];

    /**
     * The device `userAgent` describes, or `null` when there is no user
     * agent or it says nothing this can read.
     */
    public static describe(userAgent: string | null): SessionDevice | null
    {
        if (userAgent === null || userAgent === "")
        {
            return null;
        }

        const parsed = UserAgentDescriber.parse(userAgent);

        return parsed.outcome === "parsed" ? UserAgentDescriber.deviceFrom(parsed.reading) : null;
    }

    /**
     * The device a library reading describes, keeping each field only when
     * it reads as that field, and `null` when none does. Public so the
     * reading can be checked whatever the library hands back: its output is
     * text taken from a request header, and a later version of the library
     * may name things this one never does.
     */
    public static deviceFrom(reading: UserAgentReading): SessionDevice | null
    {
        const browserName = UserAgentDescriber.nameOrNull(reading.browserName);
        const operatingSystemName = UserAgentDescriber.nameOrNull(reading.operatingSystemName);
        const device: SessionDevice = {
            type: UserAgentDescriber.deviceTypeOf(reading.platformType, browserName),
            browserName: browserName,
            browserVersion: UserAgentDescriber.versionOrNull(reading.browserVersion),
            operatingSystemName: operatingSystemName,
            operatingSystemVersion: operatingSystemName === UserAgentDescriber.WINDOWS_NAME
                ? UserAgentDescriber.windowsVersionOrNull(reading.operatingSystemVersion)
                : UserAgentDescriber.versionOrNull(reading.operatingSystemVersion),
        };

        return Object.values(device).every((field) => field === null) ? null : Object.freeze(device);
    }

    /**
     * The library's reading of `userAgent`, as untrusted values. A user
     * agent comes from outside the process, so a failure inside the
     * library is a reading of nothing, never a failed request.
     */
    private static parse(userAgent: string):
        | { readonly outcome: "parsed"; readonly reading: UserAgentReading }
        | { readonly outcome: "unparsable" }
    {
        try
        {
            const parser = Bowser.getParser(userAgent);
            const browser: { readonly name?: unknown; readonly version?: unknown } = parser.getBrowser();
            const operatingSystem: { readonly name?: unknown; readonly version?: unknown } = parser.getOS();
            const platformType: unknown = parser.getPlatformType(true);

            return {
                outcome: "parsed",
                reading: {
                    platformType: platformType,
                    browserName: browser.name,
                    browserVersion: browser.version,
                    operatingSystemName: operatingSystem.name,
                    operatingSystemVersion: operatingSystem.version,
                },
            };
        }
        catch (parseFailure)
        {
            // With no logger bound, as in a unit test, nothing is logged.
            if (hasGlobalLogger())
            {
                log().channel("Session").debug(
                    "A user agent could not be read for its device details, so the session's device reads as unknown.",
                    { error: String(parseFailure) }
                );
            }

            return { outcome: "unparsable" };
        }
    }

    private static deviceTypeOf(platformType: unknown, browserName: string | null): SessionDeviceType | null
    {
        if (typeof platformType !== "string" || Object.hasOwn(UserAgentDescriber.DEVICE_TYPES_BY_PLATFORM, platformType) === false)
        {
            return null;
        }

        const deviceType = UserAgentDescriber.DEVICE_TYPES_BY_PLATFORM[platformType] ?? null;

        if (deviceType === SessionDeviceType.Bot
            && browserName !== null
            && UserAgentDescriber.AI_AGENT_NAMES.includes(browserName.toLowerCase()))
        {
            return SessionDeviceType.AiAgent;
        }

        return deviceType;
    }

    private static nameOrNull(value: unknown): string | null
    {
        return typeof value === "string" && UserAgentDescriber.NAME_PATTERN.test(value) ? value : null;
    }

    private static versionOrNull(value: unknown): string | null
    {
        return typeof value === "string" && UserAgentDescriber.VERSION_PATTERN.test(value) ? value : null;
    }

    private static windowsVersionOrNull(value: unknown): string | null
    {
        return typeof value === "string" && UserAgentDescriber.WINDOWS_VERSION_PATTERN.test(value) ? value : null;
    }
}
