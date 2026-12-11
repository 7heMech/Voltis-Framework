import { describe, expect, test } from "bun:test";

import { CrossOriginRequestError } from "#voltis/modules/Client/Errors/CrossOriginRequestError";
import { VoltisClient } from "#voltis/modules/Client/VoltisClient";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FakeClientPage } from "#voltis/modules/Testing/Internal/Client/FakeClientPage";
import { ScriptedFetch } from "#voltis/modules/Testing/Internal/Client/ScriptedFetch";

/**
 * The client sends the session's cookie and the CSRF token, so it calls
 * the page's own origin and nothing else. An address is read against
 * that origin the way a browser reads it, so every way of writing
 * another origin is refused, including the ones a browser rewrites
 * (a backslash read as a slash, a tab or a newline it drops), and an
 * address on another scheme that reports the same origin, such as a
 * `blob:` URL the page made. Nothing is sent for a refused address.
 */

const ORIGIN = "https://app.example.com";

async function refusalOf(path: string, origin: string = ORIGIN): Promise<{ readonly refusal: CrossOriginRequestError; readonly sent: number }>
{
    const scripted = new ScriptedFetch();
    const client = new VoltisClient({ fetch: scripted.fetch, page: new FakeClientPage({ origin: origin, csrfToken: "token" }) });
    const refusal = await FailureCapture.rejection(async () => await client.post(path, {}), CrossOriginRequestError);

    return { refusal: refusal, sent: scripted.requests.length };
}

async function addressSentFor(path: string): Promise<string>
{
    const scripted = new ScriptedFetch().answerEmpty(204);

    await new VoltisClient({ fetch: scripted.fetch, page: new FakeClientPage({ origin: ORIGIN }) }).get(path);

    return scripted.latest.address;
}

describe("VoltisClient's own-origin rule", () =>
{
    test.each([
        ["another host", "https://elsewhere.example/data"],
        ["a scheme-relative address", "//elsewhere.example/data"],
        ["a slash then a backslash, which a browser reads as two slashes", "/\\elsewhere.example/data"],
        ["two backslashes", "\\\\elsewhere.example/data"],
        ["the same host on another scheme", "http://app.example.com/data"],
        ["the same host on another port", "https://app.example.com:8443/data"],
        ["a user name before another host", "https://user@elsewhere.example/data"],
        ["the page's host as a user name before another host", "https://app.example.com@elsewhere.example/data"],
        ["a leading tab, which a browser drops", "\thttps://elsewhere.example/data"],
        ["a newline inside the two slashes, which a browser drops", "/\n/elsewhere.example/data"],
        ["a carriage return inside the two slashes", "/\r/elsewhere.example/data"],
        ["a percent-encoded dot in the host", "//elsewhere%2Eexample/data"],
        ["a look-alike subdomain of another site", "https://app.example.com.elsewhere.example/data"],
        ["a script", "javascript:alert(1)"],
        ["a data URL", "data:application/json,{}"],
        ["a blob URL the page made, which reports the page's own origin", `blob:${ORIGIN}/5b1f2a9e-0000-4000-8000-000000000000`],
        ["a file URL", "file:///etc/passwd"],
    ])("%s is refused, and nothing is sent", async (_label, path) =>
    {
        const { refusal, sent } = await refusalOf(path);

        expect(sent).toBe(0);
        expect(refusal.code).toBe("client-cross-origin-request");
        expect(refusal.message).toStartWith("VoltisClient sends requests to the application the page was loaded from");
    });

    test("a page whose origin is null, as a sandboxed frame or a file opened from disk has, refuses every address, with the parse failure as the cause", async () =>
    {
        const { refusal, sent } = await refusalOf("/data/events", "null");

        expect(sent).toBe(0);
        expect(refusal.cause).toBeInstanceOf(TypeError);
    });

    test.each([
        ["a path from the root", "/data/events", `${ORIGIN}/data/events`],
        ["a path with a query", "/data/events?page=2&sort=title", `${ORIGIN}/data/events?page=2&sort=title`],
        ["a relative path", "data/events", `${ORIGIN}/data/events`],
        ["a path that climbs above the root, which stays at it", "../../data/events", `${ORIGIN}/data/events`],
        ["a query alone", "?page=2", `${ORIGIN}/?page=2`],
        ["the page's own origin written in full", `${ORIGIN}/data/events`, `${ORIGIN}/data/events`],
        ["the page's own origin in capitals", "HTTPS://APP.EXAMPLE.COM/data/events", `${ORIGIN}/data/events`],
        ["the page's own origin with its scheme's own port", "https://app.example.com:443/data/events", `${ORIGIN}/data/events`],
        ["an encoded slash in a path", "/data/a%2Fb", `${ORIGIN}/data/a%2Fb`],
    ])("%s is sent to the page's own origin", async (_label, path, address) =>
    {
        expect(await addressSentFor(path)).toBe(address);
    });

    test.each(["get", "delete", "put", "patch"] as const)("%s() refuses another origin as post() does", async (methodName) =>
    {
        const scripted = new ScriptedFetch();
        const client = new VoltisClient({ fetch: scripted.fetch, page: new FakeClientPage({ origin: ORIGIN }) });

        const send = client[methodName].bind(client) as (path: string) => Promise<unknown>;

        await FailureCapture.rejection(async () => await send("//elsewhere.example/data"), CrossOriginRequestError);

        expect(scripted.requests).toEqual([]);
    });
});
