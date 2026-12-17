import { describe, expect, spyOn, test } from "bun:test";
import { SecurityHeaderStamper } from "#voltis/modules/Http/SecurityHeaders/SecurityHeaderStamper";
import { SecurityHeadersConfigurationNormaliser } from "#voltis/modules/Http/SecurityHeaders/SecurityHeadersConfigurationNormaliser";
import { RouteSecurityHeadersMode } from "#voltis/modules/Http/SecurityHeaders/Enums/RouteSecurityHeadersMode";
import { createInheritedRouteSecurityHeadersDefinition } from "#voltis/modules/Http/SecurityHeaders/Helpers/createInheritedRouteSecurityHeadersDefinition";
import { cloneRouteSecurityHeadersDefinition } from "#voltis/modules/Http/SecurityHeaders/Helpers/cloneRouteSecurityHeadersDefinition";
import { createRequestContext } from "#voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";
import { testContext } from "#voltis/modules/Testing/Internal/Http/TestRequestFactory";
import type { RouteSecurityHeadersDefinition } from "#voltis/modules/Http/SecurityHeaders/Types/RouteSecurityHeaders";

const normaliser = new SecurityHeadersConfigurationNormaliser();

const HSTS_HEADER_NAME = "Strict-Transport-Security";

// The value `hsts: {}` builds — HSTS is opt-in, so this only ever reaches a
// policy through an explicit enable, never through the zero-config default.
const STANDARD_HSTS_VALUE = "max-age=31536000; includeSubDomains";

/** The four unconditional secure defaults as name → value expectations. */
const expectedDefaultHeaders: readonly [string, string][] = [
    ["X-Content-Type-Options", "nosniff"],
    ["X-Frame-Options", "SAMEORIGIN"],
    ["Referrer-Policy", "strict-origin-when-cross-origin"],
    ["X-XSS-Protection", "0"],
];

/** Every header name the default policy can ever stamp — used to prove total absence. */
const allDefaultStampedNames: readonly string[] = [
    ...expectedDefaultHeaders.map(([headerName]) => headerName),
    HSTS_HEADER_NAME,
];

function createDefaultStamper(): SecurityHeaderStamper
{
    return new SecurityHeaderStamper(normaliser.normalise(undefined));
}

/** A stamper whose policy opts in to the standard HSTS — the enabled-HSTS counterpart of the default. */
function createHstsEnabledStamper(): SecurityHeaderStamper
{
    return new SecurityHeaderStamper(normaliser.normalise({ hsts: {} }));
}

function countHeaderNames(headers: Headers): number
{
    return [...headers.keys()].length;
}

function expectDefaultHeadersStamped(headers: Headers): void
{
    for (const [headerName, expectedValue] of expectedDefaultHeaders)
    {
        expect(headers.get(headerName)).toBe(expectedValue);
    }
}

/** A route-state holder flipped to DISABLED — the `.withoutSecurityHeaders()` end state. */
function createDisabledRouteState(): RouteSecurityHeadersDefinition
{
    const routeState = createInheritedRouteSecurityHeadersDefinition();
    routeState.mode = RouteSecurityHeadersMode.DISABLED;

    return routeState;
}

describe("SecurityHeaderStamper", () => {
    describe("applyToHeaders", () => {
        test("stamps exactly the four default pairs on an empty Headers when the connection is insecure — nothing extra", () => {
            const headers = new Headers();

            createDefaultStamper().applyToHeaders(headers, false);

            expectDefaultHeadersStamped(headers);
            expect(headers.has(HSTS_HEADER_NAME)).toBe(false);
            expect(countHeaderNames(headers)).toBe(4);
        });

        test("adds Strict-Transport-Security with the prebuilt value when HSTS is opted in and the connection is secure", () => {
            const headers = new Headers();

            createHstsEnabledStamper().applyToHeaders(headers, true);

            expectDefaultHeadersStamped(headers);
            expect(headers.get(HSTS_HEADER_NAME)).toBe(STANDARD_HSTS_VALUE);
            expect(countHeaderNames(headers)).toBe(5);
        });

        test("never emits Strict-Transport-Security from the default policy, even on a secure connection — HSTS is opt-in", () => {
            const headers = new Headers();

            createDefaultStamper().applyToHeaders(headers, true);

            expectDefaultHeadersStamped(headers);
            expect(headers.has(HSTS_HEADER_NAME)).toBe(false);
            expect(countHeaderNames(headers)).toBe(4);
        });

        test("stamps every configured pair — a policy carrying CSP and Permissions-Policy lands all six headers", () => {
            const fullPolicyStamper = new SecurityHeaderStamper(normaliser.normalise({
                contentSecurityPolicy: { policy: "default-src 'self'" },
                permissionsPolicy: "camera=()",
            }));
            const headers = new Headers();

            fullPolicyStamper.applyToHeaders(headers, false);

            expectDefaultHeadersStamped(headers);
            expect(headers.get("Content-Security-Policy")).toBe("default-src 'self'");
            expect(headers.get("Permissions-Policy")).toBe("camera=()");
            expect(countHeaderNames(headers)).toBe(6);
        });
    });

    describe("set-if-absent semantics", () => {
        test("a pre-set X-Frame-Options: DENY survives while every sibling default still stamps", () => {
            const headers = new Headers();
            headers.set("X-Frame-Options", "DENY");

            createDefaultStamper().applyToHeaders(headers, false);

            expect(headers.get("X-Frame-Options")).toBe("DENY");
            expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
            expect(headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
            expect(headers.get("X-XSS-Protection")).toBe("0");
            expect(countHeaderNames(headers)).toBe(4);
        });

        test("a pre-set Strict-Transport-Security survives an enabled-HSTS stamp on a secure connection — the HSTS gate is set-if-absent too", () => {
            const headers = new Headers();
            headers.set(HSTS_HEADER_NAME, "max-age=60");

            createHstsEnabledStamper().applyToHeaders(headers, true);

            expect(headers.get(HSTS_HEADER_NAME)).toBe("max-age=60");
            expectDefaultHeadersStamped(headers);
        });

        test("a header pre-set under different casing (x-frame-options) is still respected — WHATWG Headers name matching is case-insensitive", () => {
            const headers = new Headers();
            headers.set("x-frame-options", "DENY");

            createDefaultStamper().applyToHeaders(headers, false);

            // One X-Frame-Options entry, carrying the pre-set value — the
            // stamper must not see the lowercase spelling as a different
            // header and overwrite or duplicate it.
            expect(headers.get("X-Frame-Options")).toBe("DENY");
            expect(countHeaderNames(headers)).toBe(4);
        });
    });

    describe("stampResponse (route-state awareness)", () => {
        test("a request with no route state stamps the defaults — unmatched requests are always hardened, and even a secure one carries no HSTS from the default policy", () => {
            const context = createRequestContext("/unmatched");
            const stamper = createDefaultStamper();

            stamper.stampResponse(context, context.response);

            expectDefaultHeadersStamped(context.response.headers);
            // createRequestContext targets https://voltis.test, so the request
            // IS secure — the absent header therefore pins the opt-in posture,
            // not the secure gate.
            expect(context.request.secure()).toBe(true);
            expect(context.response.headers.has(HSTS_HEADER_NAME)).toBe(false);
        });

        test("a route in INHERIT mode stamps the defaults, and an opted-in HSTS rides along on a secure request", () => {
            const context = createRequestContext("/inherited");
            const stamper = createHstsEnabledStamper();

            stamper.prepareRequestState(context, createInheritedRouteSecurityHeadersDefinition());
            stamper.stampResponse(context, context.response);

            expectDefaultHeadersStamped(context.response.headers);
            expect(context.response.headers.get(HSTS_HEADER_NAME)).toBe(STANDARD_HSTS_VALUE);
        });

        test("a route disabled via .withoutSecurityHeaders() stamps nothing — all five names stay absent", () => {
            const context = createRequestContext("/opted-out");
            const stamper = createDefaultStamper();

            // Cloned exactly as group inheritance clones a holder into each
            // route — the clone must carry the DISABLED mode with it.
            stamper.prepareRequestState(context, cloneRouteSecurityHeadersDefinition(createDisabledRouteState()));
            stamper.stampResponse(context, context.response);

            for (const headerName of allDefaultStampedNames)
            {
                expect(context.response.headers.has(headerName)).toBe(false);
            }
        });

        test("an insecure request stamps the four defaults but never Strict-Transport-Security", () => {
            const context = testContext(new Request("http://voltis.test/plain"));
            const stamper = createDefaultStamper();

            stamper.stampResponse(context, context.response);

            expect(context.request.secure()).toBe(false);
            expectDefaultHeadersStamped(context.response.headers);
            expect(context.response.headers.has(HSTS_HEADER_NAME)).toBe(false);
        });

        test("a policy without HSTS never asks whether the request was secure — the answer parses the URL and the peer's address for nothing", () => {
            const context = createRequestContext("/no-hsts");
            const secureSpy = spyOn(context.request, "secure");

            createDefaultStamper().stampResponse(context, context.response);

            expect(secureSpy).not.toHaveBeenCalled();
            expectDefaultHeadersStamped(context.response.headers);
        });

        test("a policy with HSTS asks whether the request was secure, and an insecure request still gets no Strict-Transport-Security", () => {
            const context = testContext(new Request("http://voltis.test/plain"));
            const secureSpy = spyOn(context.request, "secure");

            createHstsEnabledStamper().stampResponse(context, context.response);

            expect(secureSpy).toHaveBeenCalledTimes(1);
            expectDefaultHeadersStamped(context.response.headers);
            expect(context.response.headers.has(HSTS_HEADER_NAME)).toBe(false);
        });
    });

    describe("withDefaultPolicy", () => {
        test("stamps the concrete secure floor — the four defaults by exact name and value, with no HSTS even on a secure connection", () => {
            // This fallback is what every headless/test kernel and the
            // server's out-of-band responses stamp — the framework's actual
            // secure floor — so the assertions pin the concrete artefact
            // rather than comparing the factory to its own construction,
            // which would move in lockstep with any regression.
            const factoryHeaders = new Headers();

            SecurityHeaderStamper.withDefaultPolicy().applyToHeaders(factoryHeaders, true);

            expectDefaultHeadersStamped(factoryHeaders);
            expect(factoryHeaders.has(HSTS_HEADER_NAME)).toBe(false);
            expect(countHeaderNames(factoryHeaders)).toBe(4);
        });
    });

    describe("preserveSecurityHeadersBeforeReset and the post-reset restore", () => {
        test("captures only security-family names — a preserved X-Frame-Options rides through a reset while a non-family header stays gone", () => {
            const context = createRequestContext("/errored");
            const stamper = createDefaultStamper();

            context.response.setHeader("X-Frame-Options", "DENY");
            context.response.setHeader("X-Request-Marker", "abc123");

            stamper.preserveSecurityHeadersBeforeReset(context, context.response);
            context.response.reset();
            stamper.stampResponse(context, context.response);

            expect(context.response.headers.get("X-Frame-Options")).toBe("DENY");
            expect(context.response.headers.get("X-Request-Marker")).toBeNull();
            expect(context.response.headers.get("X-Content-Type-Options")).toBe("nosniff");
            expect(countHeaderNames(context.response.headers)).toBe(4);
        });

        test("the restore is set-if-absent — a value the error render wrote explicitly beats the preserved one", () => {
            const context = createRequestContext("/errored");
            const stamper = createDefaultStamper();

            context.response.setHeader("X-Frame-Options", "DENY");
            stamper.preserveSecurityHeadersBeforeReset(context, context.response);
            context.response.reset();

            // The error render's own write, landing after the reset — it
            // must win over the value preserved off the failed response.
            context.response.setHeader("X-Frame-Options", "SAMEORIGIN");
            stamper.stampResponse(context, context.response);

            expect(context.response.headers.get("X-Frame-Options")).toBe("SAMEORIGIN");
        });

        test("a DISABLED route still restores preserved values while the policy stamp stays off — preservation is the app's write, not framework policy", () => {
            const context = createRequestContext("/opted-out-errored");
            const stamper = createDefaultStamper();

            stamper.prepareRequestState(context, createDisabledRouteState());
            context.response.setHeader("Content-Security-Policy", "default-src 'none'");

            stamper.preserveSecurityHeadersBeforeReset(context, context.response);
            context.response.reset();
            stamper.stampResponse(context, context.response);

            expect(context.response.headers.get("Content-Security-Policy")).toBe("default-src 'none'");

            for (const headerName of allDefaultStampedNames)
            {
                expect(context.response.headers.has(headerName)).toBe(false);
            }

            expect(countHeaderNames(context.response.headers)).toBe(1);
        });

        test("cascading captures merge — the newest value wins per header and a header only the earlier capture saw is kept", () => {
            const context = createRequestContext("/twice-errored");
            const stamper = createDefaultStamper();

            context.response.setHeader("X-Frame-Options", "DENY");
            context.response.setHeader("Referrer-Policy", "no-referrer");
            stamper.preserveSecurityHeadersBeforeReset(context, context.response);
            context.response.reset();

            // A second failure after the first render wrote its own value:
            // its capture must supersede the earlier X-Frame-Options while
            // keeping the Referrer-Policy only the first capture saw.
            context.response.setHeader("X-Frame-Options", "SAMEORIGIN");
            stamper.preserveSecurityHeadersBeforeReset(context, context.response);
            context.response.reset();

            stamper.stampResponse(context, context.response);

            expect(context.response.headers.get("X-Frame-Options")).toBe("SAMEORIGIN");
            expect(context.response.headers.get("Referrer-Policy")).toBe("no-referrer");
            expect(countHeaderNames(context.response.headers)).toBe(4);
        });

        test("preserving a response with no family headers records nothing — the stamp behaves exactly as if no capture ran", () => {
            const context = createRequestContext("/nothing-written");
            const stamper = createDefaultStamper();

            stamper.preserveSecurityHeadersBeforeReset(context, context.response);
            context.response.reset();
            stamper.stampResponse(context, context.response);

            expectDefaultHeadersStamped(context.response.headers);
            expect(countHeaderNames(context.response.headers)).toBe(4);
        });
    });
});

describe("SecurityHeaderStamper.referrerPolicy", () => {
    // context.redirect.back() reads the application's own referrer
    // policy through this getter, to know whether a browser sends the
    // path of the page a request came from.
    test.each([
        ["the default policy", undefined, "strict-origin-when-cross-origin"],
        ["a configured value", { referrerPolicy: "no-referrer" }, "no-referrer"],
        ["the header switched off with false", { referrerPolicy: false }, null],
        ["the header switched off with null", { referrerPolicy: null }, null],
    ] as const)("%s gives %p", (_label, securityHeadersConfig, referrerPolicy) => {
        const stamper = new SecurityHeaderStamper(new SecurityHeadersConfigurationNormaliser().normalise(securityHeadersConfig as never));

        expect(stamper.referrerPolicy).toBe(referrerPolicy);
    });
});
