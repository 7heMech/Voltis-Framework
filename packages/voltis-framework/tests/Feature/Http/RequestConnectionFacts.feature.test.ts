import { describe, expect, test } from "bun:test";
import { LifecycleAppFixture } from "../Support/LifecycleAppFixture";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";

/**
 * The server-observed connection facts — the originating client IP and the
 * request scheme — threaded from the real socket into the request `Context`.
 *
 * On a loopback round-trip the socket peer is localhost and the bound server
 * is plain HTTP, so `request.clientIp()` resolves to a loopback address and
 * `request.scheme()` resolves to `"http"`. Proving this end to end confirms
 * the server reads `requestIP(...)` and its own bound scheme and hands both to
 * `Context.create`, rather than leaving them at their test-time defaults
 * (`null` IP, URL-derived scheme).
 */
describe("HTTP request connection facts (feature)", () => {
    FeatureTestHarness.installIsolation();

    const loopbackAddresses: ReadonlySet<string> = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

    test("GET /whoami over loopback resolves a loopback client IP and the http scheme", async () => {
        const featureApp = await LifecycleAppFixture.serve();

        const response = await featureApp.fetch("/whoami");

        expect(response.status).toBe(200);

        const body = await response.json() as { ip: string | null; scheme: string };

        // The socket peer on a loopback request is localhost — IPv4 or IPv6
        // form, depending on how the OS bound the ephemeral port. A non-null
        // loopback value proves the raw socket IP was threaded through, not
        // the test-time `null` default of an unsourced request.
        expect(body.ip).not.toBeNull();
        expect(loopbackAddresses.has(body.ip as string)).toBe(true);

        // The fixture binds plain HTTP (no TLS), so the server's own bound
        // scheme — captured once from `server.url` and passed into every
        // request — is "http".
        expect(body.scheme).toBe("http");
    });
});
