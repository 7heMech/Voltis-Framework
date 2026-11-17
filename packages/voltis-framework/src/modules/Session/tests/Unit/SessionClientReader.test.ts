import { describe, expect, test } from "bun:test";

import { SessionClientReader } from "@voltis/modules/Session/Internal/SessionClientReader";
import { testRequest } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";

/**
 * What a session stores about a request's client: its address and its
 * user agent. Both come from outside the process, so each is kept only
 * inside the domain its column and its readers can carry, and anything
 * else is stored as null rather than repaired.
 */

/** The client a request with `headers` from `remoteIp` stores, or from no address at all when it is `null`. */
function clientOf(headers: Record<string, string>, remoteIp: string | null = "203.0.113.9")
{
    return SessionClientReader.read(testRequest(new Request("http://app.test/", { headers }), remoteIp === null ? {} : { remoteIp }));
}

/**
 * The user agent stored for a request sending `userAgent`, or that the
 * platform refused the header before any request was built, which a
 * real client's header meets too.
 */
function storedUserAgentFor(userAgent: string): string | null | "refused-by-the-platform"
{
    const headers = new Headers();

    try
    {
        headers.set("User-Agent", userAgent);
    }
    catch (headerRefusal)
    {
        expect(headerRefusal).toBeInstanceOf(TypeError);

        return "refused-by-the-platform";
    }

    return SessionClientReader.read(testRequest(new Request("http://app.test/", { headers }))).userAgent;
}

describe("SessionClientReader — the user agent", () =>
{
    test("a printable ASCII user agent is stored as sent", () =>
    {
        const userAgent = "Mozilla/5.0 (X11; Linux x86_64) Firefox/127.0";

        expect(clientOf({ "User-Agent": userAgent }).userAgent).toBe(userAgent);
    });

    test("one longer than the limit is cut at the limit, and one at the limit is kept whole", () =>
    {
        const limit = SessionClientReader.MAXIMUM_USER_AGENT_LENGTH;

        expect(clientOf({ "User-Agent": "a".repeat(limit) }).userAgent).toHaveLength(limit);
        expect(clientOf({ "User-Agent": "a".repeat(limit + 500) }).userAgent).toBe("a".repeat(limit));
    });

    test("one with no header, or an empty one, stores null", () =>
    {
        expect(clientOf({}).userAgent).toBeNull();
        expect(clientOf({ "User-Agent": "" }).userAgent).toBeNull();
    });

    test("one holding anything but printable ASCII is never stored, never a guess at its encoding", () =>
    {
        for (const userAgent of ["Mozilla\x7F", "Mozilla\x1b[2J", "Mozilla \u00E9", "Mozilla \u{1F642}", "Mozilla\x00"])
        {
            const stored = storedUserAgentFor(userAgent);

            expect([userAgent.length, stored === null || stored === "refused-by-the-platform"]).toEqual([userAgent.length, true]);
        }
    });
});

describe("SessionClientReader — the address", () =>
{
    test("an IPv4 or IPv6 address is stored", () =>
    {
        expect(clientOf({}, "203.0.113.9").ipAddress).toBe("203.0.113.9");
        expect(clientOf({}, "2001:db8::1").ipAddress).toBe("2001:db8::1");
    });

    test("an address the connection reports that is not an IP address stores null, never the text", () =>
    {
        for (const remoteIp of ["not an address", "203.0.113.9\r\n", "999.1.1.1", "203.0.113.9; drop"])
        {
            expect([remoteIp, clientOf({}, remoteIp).ipAddress]).toEqual([remoteIp, null]);
        }
    });

    test("a request with no address stores null", () =>
    {
        expect(clientOf({}, null).ipAddress).toBeNull();
    });

    test("whether the request arrived over HTTPS is read from the request", () =>
    {
        expect(SessionClientReader.read(testRequest(new Request("https://app.test/"))).isSecureRequest).toBe(true);
        expect(SessionClientReader.read(testRequest(new Request("http://app.test/"))).isSecureRequest).toBe(false);
    });
});
