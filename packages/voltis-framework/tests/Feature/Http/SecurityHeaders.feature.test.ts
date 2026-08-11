import { describe, expect, test } from "bun:test";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureFixtureComposer } from "../Support/FeatureFixtureComposer";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";

/**
 * Black-box coverage of the assembled security-header surface driven over a
 * real loopback socket: the default policy a zero-config boot stamps, a
 * configured `http.securityHeaders` block crossing boot → normaliser →
 * stamper → wire, the trusted-proxy path that gates HSTS on
 * `request.secure()`, the route-level `.withoutSecurityHeaders()` opt-out,
 * and the always-stamp guarantee for unmatched (404) requests.
 *
 * The committed `minimal-app` fixture (NO `securityHeaders` block) proves
 * the secure defaults arrive with zero configuration. The configured
 * scenario is COMPOSED over the same base — it is exactly "minimal-app plus
 * a delta", and the suite never imports a class from the fixture tree, so
 * the compose-vs-commit rules point at composition: the committed footprint
 * is just the two override files under `fixtures/http-security-headers/`.
 */

/**
 * Composes the configured security-headers scenario over `minimal-app`:
 * every configurable family varied (frameOptions DENY, hsts max-age 60,
 * report-only CSP, Permissions-Policy), the loopback peer trusted as a
 * proxy so a test-supplied `X-Forwarded-Proto: https` makes the HSTS gate
 * observable over plain HTTP, and a routes variant adding the `/bare`
 * `.withoutSecurityHeaders()` route. Cleanup is automatic —
 * `installIsolation()` removes every composed root after each test.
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

            // HSTS is enabled by default but gated on `request.secure()` —
            // minimal-app trusts no proxies and the socket is plain HTTP, so
            // the header must never reach the wire (browsers ignore HSTS over
            // HTTP; emitting it would only mislead).
            expect(response.headers.get("Strict-Transport-Security")).toBeNull();

            // CSP and Permissions-Policy are off by default — a framework-
            // imposed policy would break real apps.
            expect(response.headers.get("Content-Security-Policy")).toBeNull();
            expect(response.headers.get("Content-Security-Policy-Report-Only")).toBeNull();
            expect(response.headers.get("Permissions-Policy")).toBeNull();
        });
    });

    describe("a configured securityHeaders block, end to end", () =>
    {
        test("frameOptions DENY replaces the default, report-only CSP and Permissions-Policy switch on, and the unconfigured defaults still stamp", async () =>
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

    describe("route-level opt-out with .withoutSecurityHeaders()", () =>
    {
        test("an opted-out route's response carries none of the security headers — even HSTS on a secure request — while Date proves finalisation still ran", async () =>
        {
            const app = await FeatureApp.serve(await composeSecurityHeadersApp());

            // Send the trusted forwarded proto too, so a leak of the
            // HSTS branch past the opt-out would be visible.
            const response = await app.fetch("/bare", {
                headers: { "X-Forwarded-Proto": "https" },
            });

            expect(response.status).toBe(200);
            expect(await response.json()).toEqual({ message: "bare" });

            for (const headerName of allSecurityHeaderNames)
            {
                expect(response.headers.get(headerName)).toBeNull();
            }

            // The response still went through kernel finalisation — the Date
            // stamp lands just before the security-header step — so the empty
            // set above is the opt-out working, not a short-circuited path.
            expect(response.headers.get("Date")).not.toBeNull();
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
