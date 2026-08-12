import { describe, expect, test } from "bun:test";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureFixtureComposer } from "../Support/FeatureFixtureComposer";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";

/**
 * Black-box coverage of the assembled security-header surface driven over a
 * real loopback socket: the default policy a zero-config boot stamps, a
 * configured `http.securityHeaders` block crossing boot → normaliser →
 * stamper → wire (with the route-level `.withoutSecurityHeaders()` opt-out
 * proven against the same booted app), the trusted-proxy path that gates an
 * opted-in HSTS on `request.secure()`, the spoofed-scheme canary for the
 * same gate, and the always-stamp guarantee for unmatched (404) requests.
 *
 * The committed `minimal-app` fixture (NO `securityHeaders` block) proves
 * the secure defaults arrive with zero configuration. The configured
 * scenarios are COMPOSED over the same base — each is exactly "minimal-app
 * plus a delta", and the suite never imports a class from the fixture tree,
 * so the compose-vs-commit rules point at composition: the committed
 * footprint is just the override files under `fixtures/http-security-headers/`.
 */

/**
 * Composes the configured security-headers scenario over `minimal-app`:
 * every configurable family varied (frameOptions DENY, HSTS opted in with a
 * shrunk max-age of 60, report-only CSP, Permissions-Policy), the loopback
 * peer trusted as a proxy so a test-supplied `X-Forwarded-Proto: https`
 * makes the HSTS gate observable over plain HTTP, and a routes variant
 * adding the `/bare` `.withoutSecurityHeaders()` route. Cleanup is
 * automatic — `installIsolation()` removes every composed root after each
 * test.
 */
function composeSecurityHeadersApp(): Promise<string>
{
    return FeatureFixtureComposer.compose("minimal-app", {
        "config/http.ts": {
            copyFrom: FeatureFixtureComposer.overridePath("http-security-headers", "http-security-headers-block.ts"),
        },
        "modules/Hello/Interface/Routes/hello.routes.ts": {
            copyFrom: FeatureFixtureComposer.overridePath("http-security-headers", "hello-routes-with-bare-opt-out.ts"),
        },
    });
}

/**
 * Composes the HSTS spoof-canary scenario: HSTS enabled, NO trusted
 * proxies — so the only thing that could ever open the emission gate is a
 * client-supplied forwarded scheme, which the trust gate must refuse.
 */
function composeHstsEnabledUntrustedPeerApp(): Promise<string>
{
    return FeatureFixtureComposer.compose("minimal-app", {
        "config/http.ts": {
            copyFrom: FeatureFixtureComposer.overridePath("http-security-headers", "http-hsts-enabled-untrusted-peer.ts"),
        },
    });
}

describe("HTTP security response headers over the wire (feature)", () =>
{
    FeatureTestHarness.installIsolation();

    // Every header name the feature can emit — used by the opt-out case to
    // prove `.withoutSecurityHeaders()` suppresses the whole family, not
    // just the four defaults.
    const allSecurityHeaderNames = [
        "X-Content-Type-Options",
        "X-Frame-Options",
        "Referrer-Policy",
        "X-XSS-Protection",
        "Strict-Transport-Security",
        "Content-Security-Policy",
        "Content-Security-Policy-Report-Only",
        "Permissions-Policy",
    ] as const;

    describe("zero-config secure defaults", () =>
    {
        test("a fixture with no securityHeaders block stamps the four defaults, and HSTS stays absent over the plain-HTTP loopback", async () =>
        {
            const app = await FeatureApp.serve("minimal-app");

            const response = await app.fetch("/hello");

            expect(response.status).toBe(200);

            // The four unconditional defaults, exactly as the normaliser
            // prebuilds them with an absent config block.
            expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
            expect(response.headers.get("X-Frame-Options")).toBe("SAMEORIGIN");
            expect(response.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
            expect(response.headers.get("X-XSS-Protection")).toBe("0");

            // HSTS is opt-in and this fixture configures nothing, so the
            // header must never reach the wire — a deployment promise the
            // framework refuses to make on an unconfigured app's behalf.
            expect(response.headers.get("Strict-Transport-Security")).toBeNull();

            // CSP and Permissions-Policy are off by default too — a
            // framework-imposed policy would break real apps.
            expect(response.headers.get("Content-Security-Policy")).toBeNull();
            expect(response.headers.get("Content-Security-Policy-Report-Only")).toBeNull();
            expect(response.headers.get("Permissions-Policy")).toBeNull();
        });
    });

    describe("a configured securityHeaders block, end to end", () =>
    {
        test("frameOptions DENY replaces the default, report-only CSP and Permissions-Policy switch on, and a .withoutSecurityHeaders() route in the same app emits nothing", async () =>
        {
            const app = await FeatureApp.serve(await composeSecurityHeadersApp());

            const response = await app.fetch("/hello");

            expect(response.status).toBe(200);

            // The configured value replaces the SAMEORIGIN default.
            expect(response.headers.get("X-Frame-Options")).toBe("DENY");

            // `reportOnly: true` selects the report-only header NAME — the
            // enforcing header must not appear alongside it.
            expect(response.headers.get("Content-Security-Policy-Report-Only")).toBe("default-src 'self'");
            expect(response.headers.get("Content-Security-Policy")).toBeNull();

            expect(response.headers.get("Permissions-Policy")).toBe("camera=()");

            // Families the fixture leaves unconfigured keep their defaults —
            // configuring one header never disturbs the others.
            expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
            expect(response.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
            expect(response.headers.get("X-XSS-Protection")).toBe("0");

            // The opt-out, proven against the SAME booted app rather than a
            // fresh composition: /bare declares `.withoutSecurityHeaders()`,
            // and a secure forwarded proto rides along so a leak of the
            // enabled-HSTS branch past the opt-out would be visible. The
            // Date header proves finalisation still ran — the empty set is
            // the opt-out working, not a short-circuited path.
            const bareResponse = await app.fetch("/bare", {
                headers: { "X-Forwarded-Proto": "https" },
            });

            expect(bareResponse.status).toBe(200);
            expect(await bareResponse.json()).toEqual({ message: "bare" });

            for (const headerName of allSecurityHeaderNames)
            {
                expect(bareResponse.headers.get(headerName)).toBeNull();
            }

            expect(bareResponse.headers.get("Date")).not.toBeNull();
        });
    });

    describe("HSTS gated on the forwarded scheme from a trusted proxy", () =>
    {
        test("X-Forwarded-Proto: https from the trusted loopback peer emits the configured HSTS value; the same request without it emits none", async () =>
        {
            const app = await FeatureApp.serve(await composeSecurityHeadersApp());

            // The fixture trusts 127.0.0.1 as a proxy, so the forwarded proto
            // is honoured and `request.secure()` — the emission gate — is
            // true. The value is prebuilt from `maxAgeSeconds: 60` with the
            // `includeSubDomains` default; 60 is a value only the config
            // could have produced, so this pins config → wire, not the
            // framework's one-year default.
            const secureResponse = await app.fetch("/hello", {
                headers: { "X-Forwarded-Proto": "https" },
            });

            expect(secureResponse.status).toBe(200);
            expect(secureResponse.headers.get("Strict-Transport-Security")).toBe("max-age=60; includeSubDomains");

            // Same route, no forwarded proto: the request resolves as plain
            // HTTP and the gate holds the header back entirely.
            const plainResponse = await app.fetch("/hello");

            expect(plainResponse.status).toBe(200);
            expect(plainResponse.headers.get("Strict-Transport-Security")).toBeNull();
        });
    });

    describe("the HSTS trust boundary against a spoofing client", () =>
    {
        test("a spoofed X-Forwarded-Proto: https from an UNTRUSTED peer never switches an enabled HSTS on — the trust gate is the security boundary", async () =>
        {
            // HSTS enabled, NO trusted proxies: the one configuration where a
            // client-supplied header is the only thing that could open the
            // gate. The stamper's boolean gate and secure()'s trusted-proto
            // path are each unit-pinned; this is the assembled-surface canary
            // that composes them against a real socket peer.
            const app = await FeatureApp.serve(await composeHstsEnabledUntrustedPeerApp());

            const response = await app.fetch("/hello", {
                headers: { "X-Forwarded-Proto": "https" },
            });

            expect(response.status).toBe(200);
            expect(response.headers.get("Strict-Transport-Security")).toBeNull();

            // The rest of the stamp is unaffected by the refused spoof.
            expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
        });
    });

    describe("unmatched requests always stamp the defaults", () =>
    {
        test("a 404 for an unknown path carries the fixture's full configured policy — no matched route never means no hardening", async () =>
        {
            const app = await FeatureApp.serve(await composeSecurityHeadersApp());

            const response = await app.fetch("/no-such-route");

            expect(response.status).toBe(404);

            // An unmatched request records no route state, so the stamper
            // applies the boot policy unconditionally — including the
            // configured replacements and additions, not just the defaults.
            expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
            expect(response.headers.get("X-Frame-Options")).toBe("DENY");
            expect(response.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
            expect(response.headers.get("X-XSS-Protection")).toBe("0");
            expect(response.headers.get("Content-Security-Policy-Report-Only")).toBe("default-src 'self'");
            expect(response.headers.get("Permissions-Policy")).toBe("camera=()");
        });
    });
});
