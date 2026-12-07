import { describe, expect, test } from "bun:test";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { RouteContext } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { AuthTestWiring } from "@voltis/modules/Testing/Internal/Auth/AuthTestWiring";

/**
 * The client the Auth integration suites drive the kernel with. Every
 * auth case that writes depends on the real CSRF check accepting what it
 * sends, so this file sends through an `AuthTestWiring` kernel, with the
 * session, the CSRF check and the loader in front of a route that echoes
 * the request, and pins that the token it fetched gets a write through
 * and that a write without it, or from another site, is refused, and
 * that the cookie it reports is the one it sends.
 * `CsrfTokenCarrier.test.ts` pins how the token is carried.
 */

AuthTestWiring.installIsolation();

function echoHeaders(context: RouteContext): HttpResponse
{
    return context.response.json({
        token: context.request.header("X-CSRF-Token") ?? null,
        site: context.request.header("Sec-Fetch-Site") ?? null,
    });
}

describe("SignedInClient", () =>
{
    test("asks the token route before its first write, then sends the token it was given, from the app's own page", async () =>
    {
        const wiring = await AuthTestWiring.create();
        wiring.webRoute("POST", "/echo", echoHeaders);
        const client = wiring.client();

        const echoed = await client.send("POST", "/echo");
        const sent = await echoed.response.json() as { token: string | null; site: string | null };

        expect(echoed.response.status).toBe(200);
        expect(sent.site).toBe("same-origin");
        expect(sent.token).not.toBeNull();
        expect(wiring.harness.wiring.driver.calls.length).toBeGreaterThan(0);
    });

    test("sends no token on a GET, and none on a write a case marks as sending none, which the CSRF check refuses", async () =>
    {
        const wiring = await AuthTestWiring.create();
        wiring.webRoute("GET", "/echo", echoHeaders);
        wiring.webRoute("POST", "/echo", echoHeaders);
        const client = wiring.client();

        const read = await (await client.send("GET", "/echo")).response.json() as { token: string | null };
        const refused = await client.send("POST", "/echo", { sendsCsrfToken: false });

        expect(read.token).toBeNull();
        expect(refused.response.status).toBe(403);
    });

    test("a case's own headers go over the client's, so a case can send a request from another site", async () =>
    {
        const wiring = await AuthTestWiring.create();
        wiring.webRoute("POST", "/echo", echoHeaders);

        const refused = await wiring.client().send("POST", "/echo", { headers: { "Sec-Fetch-Site": "cross-site" } });

        expect(refused.response.status).toBe(403);
    });

    test("cookie is the session cookie it holds and sends back: none before its first answer, the one that answer set after", async () =>
    {
        const wiring = await AuthTestWiring.create();

        wiring.webRoute("GET", "/cookie", (context) => context.response.json({ cookie: context.request.header("Cookie") ?? null }));

        const client = wiring.client();

        expect(client.cookie).toBeNull();

        const fetched = await client.fetchCsrfToken();
        const echoed = await (await client.send("GET", "/cookie")).response.json() as { cookie: string | null };

        expect(client.cookie).toBe(fetched.sessionSetCookie?.split(";")[0] ?? "no cookie was set");
        expect(echoed.cookie).toBe(client.cookie);
    });
});
