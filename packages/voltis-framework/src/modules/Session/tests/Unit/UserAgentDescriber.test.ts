import { describe, expect, test } from "bun:test";

import { UserAgentDescriber } from "@voltis/modules/Session/Devices/UserAgentDescriber";
import { SessionDeviceType } from "@voltis/modules/Session/Enums/SessionDeviceType";
import type { UserAgentReading } from "@voltis/modules/Session/Types/UserAgentReading";

/**
 * `UserAgentDescriber` reads a session's device out of its user agent,
 * for a "your devices" page. A user agent is whatever the client says, so
 * every field is checked and bounded, a failure reads as nothing, and the
 * type is information for a list, never a security signal.
 */

const BROWSERS: readonly (readonly [string, string, Record<string, unknown>])[] = [
    [
        "Chrome on macOS",
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        { type: SessionDeviceType.Desktop, browserName: "Chrome", browserVersion: "126.0.0.0", operatingSystemName: "macOS", operatingSystemVersion: "10.15.7" },
    ],
    [
        "Chrome on an Android phone",
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36",
        { type: SessionDeviceType.Mobile, browserName: "Chrome", operatingSystemName: "Android", operatingSystemVersion: "14" },
    ],
    [
        "Safari on an iPad",
        "Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
        { type: SessionDeviceType.Tablet, browserName: "Safari", operatingSystemName: "iOS" },
    ],
    [
        "Edge on Windows, whose version the library writes with a space",
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 Edg/126.0.0.0",
        { type: SessionDeviceType.Desktop, browserName: "Microsoft Edge", operatingSystemName: "Windows", operatingSystemVersion: "NT 10.0" },
    ],
    [
        "a smart TV",
        "Mozilla/5.0 (SMART-TV; Linux; Tizen 6.0) AppleWebKit/538.1 (KHTML, like Gecko) Version/6.0 TV Safari/538.1",
        { type: SessionDeviceType.Tv, operatingSystemName: "Tizen" },
    ],
];

/** Each AI crawler or agent the library names, with a user agent it reads as that name. */
const AI_AGENTS: readonly (readonly [string, string])[] = [
    ["GPTBot", "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.1; +https://openai.com/gptbot)"],
    ["ChatGPT-User", "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot"],
    ["OAI-SearchBot", "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; OAI-SearchBot/1.0; +https://openai.com/searchbot"],
    ["ClaudeBot", "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)"],
    ["PerplexityBot", "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)"],
    ["Perplexity-User", "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Perplexity-User/1.0; +https://perplexity.ai/perplexity-user)"],
    ["YouBot", "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; YouBot/1.0; +https://about.you.com/youbot/)"],
    ["Meta-ExternalAgent", "meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)"],
    ["Meta-ExternalFetcher", "meta-externalfetcher/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)"],
    ["Meta-WebIndexer", "meta-webindexer/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)"],
];

describe("UserAgentDescriber — browsers", () =>
{
    for (const [label, userAgent, expected] of BROWSERS)
    {
        test(`${label} reads as its type, browser and operating system`, () =>
        {
            expect(UserAgentDescriber.describe(userAgent)).toMatchObject(expected);
        });
    }

    test("what it hands back is frozen", () =>
    {
        expect(Object.isFrozen(UserAgentDescriber.describe(BROWSERS[0]?.[1] ?? null))).toBe(true);
    });
});

describe("UserAgentDescriber — bots and AI agents", () =>
{
    for (const [name, userAgent] of AI_AGENTS)
    {
        test(`${name} is an AI agent`, () =>
        {
            expect(UserAgentDescriber.describe(userAgent)).toMatchObject({ type: SessionDeviceType.AiAgent, browserName: name });
        });
    }

    test("a crawler that is not an AI's, such as Googlebot or Meta-ExternalAds, stays a plain bot", () =>
    {
        expect(UserAgentDescriber.describe("Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)")?.type).toBe(SessionDeviceType.Bot);
        expect(UserAgentDescriber.describe("meta-externalads/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)")?.type).toBe(SessionDeviceType.Bot);
    });
});

describe("UserAgentDescriber — what it cannot read", () =>
{
    test("no user agent, an empty one, or one the library reads nothing from, is null", () =>
    {
        for (const userAgent of [null, "", "totally-unknown-client", "curl/8.7.1"])
        {
            expect([userAgent, UserAgentDescriber.describe(userAgent)]).toEqual([userAgent, null]);
        }
    });

    test("a very long user agent is read without trouble, and every field it yields is bounded", () =>
    {
        const device = UserAgentDescriber.describe(`Mozilla/5.0 (Windows NT 10.0) Chrome/${"9".repeat(5_000)} ${"x".repeat(100_000)}`);

        for (const field of Object.values(device ?? {}))
        {
            expect(field === null || (typeof field === "string" && field.length <= 64)).toBe(true);
        }
    });

    test("a field that does not read as a name or a version is null, never passed on", () =>
    {
        const device = UserAgentDescriber.describe("Mozilla/5.0 (compatible; <script>alert(1)</script>Bot/1.0)");

        for (const field of [device?.browserName ?? null, device?.browserVersion ?? null])
        {
            expect(field === null || /^[A-Za-z0-9][A-Za-z0-9 ._+!-]*$/u.test(field)).toBe(true);
        }
    });

    test("a user agent holding control characters or text outside ASCII yields no field holding them", () =>
    {
        for (const userAgent of ["Mozilla/5.0 Chrome/1\x1b[31m.0", "Mozilla/5.0 Chrome\u202E/126.0", "Mozilla/5.0 (\u{1F642}) Chrome/126.0"])
        {
            for (const field of Object.values(UserAgentDescriber.describe(userAgent) ?? {}))
            {
                expect(field === null || /^[\x20-\x7E]+$/u.test(String(field))).toBe(true);
            }
        }
    });

    test("input shaped to make a pattern backtrack is read quickly", () =>
    {
        const started = performance.now();

        UserAgentDescriber.describe(`${"a".repeat(50_000)}!`);
        UserAgentDescriber.describe(`Mozilla/5.0 (${"(".repeat(10_000)}`);
        UserAgentDescriber.describe(`${"Chrome/".repeat(5_000)}1`);

        expect(performance.now() - started).toBeLessThan(400);
    });
});

describe("UserAgentDescriber.deviceFrom() — whatever the library hands back", () =>
{
    /** A reading of a desktop Chrome on macOS, which each case changes one field of. */
    function readingWith(overrides: Partial<UserAgentReading>): UserAgentReading
    {
        return {
            platformType: "desktop",
            browserName: "Chrome",
            browserVersion: "126.0.0.0",
            operatingSystemName: "macOS",
            operatingSystemVersion: "10.15.7",
            ...overrides,
        };
    }

    test("an ordinary reading becomes the device, frozen", () =>
    {
        const device = UserAgentDescriber.deviceFrom(readingWith({}));

        expect(device).toEqual({ type: "desktop", browserName: "Chrome", browserVersion: "126.0.0.0", operatingSystemName: "macOS", operatingSystemVersion: "10.15.7" });
        expect(Object.isFrozen(device)).toBe(true);
    });

    const REFUSED_NAMES: readonly (readonly [string, unknown])[] = [
        ["markup", "<script>alert(1)</script>"],
        ["an escape sequence", "Chrome\x1b[31m"],
        ["a line break", "Chrome\r\nX-Injected: 1"],
        ["a right-to-left override", "Chrome\u202E"],
        ["a name past 64 characters", "C".repeat(65)],
        ["an empty name", ""],
        ["a name starting with a space", " Chrome"],
        ["a number", 42],
        ["an object", { toString: () => "Chrome" }],
        ["a list", ["Chrome"]],
        ["null", null],
    ];

    for (const [label, name] of REFUSED_NAMES)
    {
        test(`a browser or operating system name that is ${label} is null`, () =>
        {
            const device = UserAgentDescriber.deviceFrom(readingWith({ browserName: name, operatingSystemName: name }));

            expect(device?.browserName).toBeNull();
            expect(device?.operatingSystemName).toBeNull();
        });
    }

    test("a name of exactly 64 characters is kept", () =>
    {
        expect(UserAgentDescriber.deviceFrom(readingWith({ browserName: "C".repeat(64) }))?.browserName).toBe("C".repeat(64));
    });

    test("a version holding a space, a version past 32 characters, or one that is not text, is null", () =>
    {
        for (const version of ["126 beta", "9".repeat(33), "1;2", 126, null])
        {
            expect([version, UserAgentDescriber.deviceFrom(readingWith({ browserVersion: version, operatingSystemVersion: version }))?.browserVersion ?? null]).toEqual([version, null]);
        }
    });

    test("Windows alone may have a space in its version, and only in the shape Windows writes it", () =>
    {
        const onWindows = (operatingSystemVersion: unknown) => UserAgentDescriber.deviceFrom(readingWith({ operatingSystemName: "Windows", operatingSystemVersion }))?.operatingSystemVersion ?? null;

        for (const version of ["NT 10.0", "NT 6.1", "NT 5.1", "NT 10"])
        {
            expect(onWindows(version)).toBe(version);
        }

        for (const version of ["NT 10.0; Win64", "NT  10.0", "nt 10.0", "NT 10.0\r\n", "Windows NT 10.0", "NT x"])
        {
            expect([version, onWindows(version)]).toEqual([version, null]);
        }

        expect(UserAgentDescriber.deviceFrom(readingWith({ operatingSystemName: "Linux", operatingSystemVersion: "NT 10.0" }))?.operatingSystemVersion).toBeNull();
    });

    test("a platform type the module does not name is no type, an Object.prototype name included", () =>
    {
        for (const platformType of ["phone", "Desktop", "__proto__", "constructor", "toString", 1, null])
        {
            expect([platformType, UserAgentDescriber.deviceFrom(readingWith({ platformType }))?.type ?? null]).toEqual([platformType, null]);
        }
    });

    test("a bot is an AI agent only when its name is one listed, matched whatever its case", () =>
    {
        expect(UserAgentDescriber.deviceFrom(readingWith({ platformType: "bot", browserName: "gptbot" }))?.type).toBe(SessionDeviceType.AiAgent);
        expect(UserAgentDescriber.deviceFrom(readingWith({ platformType: "bot", browserName: "GPTBOT" }))?.type).toBe(SessionDeviceType.AiAgent);
        expect(UserAgentDescriber.deviceFrom(readingWith({ platformType: "bot", browserName: "GPTBot2" }))?.type).toBe(SessionDeviceType.Bot);
        expect(UserAgentDescriber.deviceFrom(readingWith({ platformType: "desktop", browserName: "GPTBot" }))?.type).toBe(SessionDeviceType.Desktop);
    });

    test("a reading in which no field reads as its field is no device at all", () =>
    {
        expect(UserAgentDescriber.deviceFrom({ platformType: "phone", browserName: "<b>", browserVersion: "1 2", operatingSystemName: 7, operatingSystemVersion: null })).toBeNull();
    });
});
