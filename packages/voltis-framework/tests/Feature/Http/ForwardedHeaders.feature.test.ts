import { describe, expect, test } from "bun:test";
import { KeepAliveConnection } from "@voltis/modules/Testing/Internal/Http/KeepAliveConnection";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureFixtureComposer } from "../Support/FeatureFixtureComposer";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";
import { LifecycleAppFixture } from "../Support/LifecycleAppFixture";

/**
 * Forwarded-header resolution over a real socket, from a trusted peer.
 *
 * The lifecycle app is composed with the loopback peer trusted, and the
 * requests are written onto a raw connection so the wire carries exactly
 * the header lines a test chooses — including a header name repeated on
 * two lines, the shape a proxy that ADDS a header produces when the
 * client sent that header too. The runtime joins repeated lines into one
 * value, client's line first, before the framework sees them; these tests
 * pin that the framework still honours the proxy's value, whichever way
 * it arrived. Which value wins within a header is owned by the resolver's
 * unit tests; this suite pins the assembled path from socket to request.
 */

type WhoamiBody = {
    readonly ip: string | null;
    readonly scheme: string;
    readonly host: string;
    readonly port: number;
};

// The lifecycle app with one of the trusted-loopback `config/http.ts`
// variants in place of its default direct-connection config.
async function serveTrustingLoopback(httpConfigOverride: string): Promise<FeatureApp>
{
    const applicationRoot = await FeatureFixtureComposer.compose("minimal-app", {
        ...LifecycleAppFixture.overrides(),
        "config/http.ts": {
            copyFrom: FeatureFixtureComposer.overridePath("http-lifecycle", httpConfigOverride),
        },
    });

    return FeatureApp.serve(applicationRoot);
}

// GET /whoami over a raw connection carrying the given header lines, read
// back as the route's JSON snapshot of what the request resolved to.
async function whoamiWithHeaderLines(
    featureApp: FeatureApp,
    headerLines: ReadonlyArray<readonly [name: string, value: string]>
): Promise<WhoamiBody>
{
    const connection = await KeepAliveConnection.open(Number(new URL(featureApp.baseUrl).port));

    try
    {
        connection.sendGetRequest("/whoami", headerLines);

        const response = await connection.readNextResponse();

        expect(response.statusLine).toBe("HTTP/1.1 200 OK");

        return JSON.parse(response.body) as WhoamiBody;
    }
    finally
    {
        connection.close();
    }
}

describe("Forwarded headers from a trusted peer over the wire (feature)", () => {
    FeatureTestHarness.installIsolation();

    test("X-Forwarded-* lines a client sent ahead of the proxy's are ignored — the proxy's later lines decide the scheme, host and port", async () => {
        const featureApp = await serveTrustingLoopback("http-trusted-loopback-proxy.ts");

        // The first line of each header is the client's attempt; the second is
        // what the trusted proxy added after it.
        const body = await whoamiWithHeaderLines(featureApp, [
            ["X-Forwarded-For", "9.9.9.9"],
            ["X-Forwarded-Proto", "https"],
            ["X-Forwarded-Host", "evil.example"],
            ["X-Forwarded-Port", "443"],
            ["X-Forwarded-For", "203.0.113.5"],
            ["X-Forwarded-Proto", "http"],
            ["X-Forwarded-Host", "shop.example.com"],
            ["X-Forwarded-Port", "8080"],
        ]);

        // The for-chain reads as usual — the address the proxy appended is
        // the client, the client's own claim sits behind it — while proto,
        // host and port take the proxy's line.
        expect(body.ip).toBe("203.0.113.5");
        expect(body.scheme).toBe("http");
        expect(body.host).toBe("shop.example.com");
        expect(body.port).toBe(8080);
    });

    test("a single X-Forwarded-* line, the header-replacing proxy's shape, is honoured as before", async () => {
        const featureApp = await serveTrustingLoopback("http-trusted-loopback-proxy.ts");

        const body = await whoamiWithHeaderLines(featureApp, [
            ["X-Forwarded-For", "203.0.113.5"],
            ["X-Forwarded-Proto", "https"],
            ["X-Forwarded-Host", "shop.example.com"],
        ]);

        expect(body.ip).toBe("203.0.113.5");
        expect(body.scheme).toBe("https");
        expect(body.host).toBe("shop.example.com");
        expect(body.port).toBe(443);
    });

    test("in RFC 7239 mode a Forwarded element the client injected ahead of the proxy's is ignored — even one naming the client's own IP", async () => {
        const featureApp = await serveTrustingLoopback("http-trusted-loopback-rfc7239.ts");

        const body = await whoamiWithHeaderLines(featureApp, [
            ["Forwarded", "for=203.0.113.9;proto=http;host=evil.example, for=203.0.113.9;proto=https;host=shop.example.com"],
        ]);

        expect(body.ip).toBe("203.0.113.9");
        expect(body.scheme).toBe("https");
        expect(body.host).toBe("shop.example.com");
        expect(body.port).toBe(443);
    });
});
