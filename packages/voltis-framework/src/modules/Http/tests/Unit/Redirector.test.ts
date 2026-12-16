import { describe, expect, test, beforeEach } from "bun:test";
import { Redirector } from "#voltis/modules/Http/Redirector";
import { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import { Router } from "#voltis/modules/Http/Routing/Router";
import { UrlGenerator } from "#voltis/modules/Http/Url/UrlGenerator";
import { RouteUrlMaterialiser } from "#voltis/modules/Http/Routing/RouteUrlMaterialiser";
import { UrlSigner } from "#voltis/modules/Http/Url/UrlSigner";
import { UnknownRouteNameError } from "#voltis/modules/Http/Routing/Errors/UnknownRouteNameError";
import { MissingRouteParameterError } from "#voltis/modules/Http/Routing/Errors/MissingRouteParameterError";
import { makeEncryptionManager } from "#voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { testRequest } from "#voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { ForwardedHeaderResolver } from "#voltis/modules/Http/TrustedProxy/ForwardedHeaderResolver";
import { TrustedProxyConfiguration } from "#voltis/modules/Http/TrustedProxy/TrustedProxyConfiguration";
import type { RequestSession } from "#voltis/modules/Session/RequestSession";

/**
 * Unit tests for {@link Redirector} — the fluent redirect builder reached via
 * `context.redirect`. The Redirector is a thin orchestrator over two
 * collaborators: it asks the {@link UrlGenerator} to resolve a target URL (for
 * `to` / `route` / `permanent`) and then writes it onto the request's
 * {@link HttpResponse} via `response.redirect(url, status)`.
 *
 * These tests construct a REAL Redirector against a REAL UrlGenerator (backed by
 * a compiled {@link Router} carrying a couple of named routes), so they exercise
 * the genuine wiring rather than a stubbed generator. The Context getter and
 * server threading are out of scope here — a Feature test owns the assembled
 * Context wiring, and the generation internals (path encoding, query merging,
 * signing) are owned by the UrlGenerator's own suite. This file pins only the
 * behaviour the Redirector itself contributes: the chosen redirect STATUS, the
 * `Location` header it sets, and that the configured HttpResponse is the value
 * handed back.
 *
 * The application base URL is `http://app.test` throughout, so an absolute,
 * same-origin redirect is expected to read `http://app.test<path>`.
 */

const APPLICATION_BASE_URL = "http://app.test";

/**
 * Build a compiled router carrying the named routes the Redirector tests need.
 * Handlers are inert — reverse routing only reads route metadata (name, path,
 * parsed segments), never executes the handler.
 */
function buildCompiledRouter(): Router
{
    const router = new Router();
    const inertHandler = (): HttpResponse => new HttpResponse();

    router.get("/dashboard", inertHandler).name("dashboard");
    router.get("/users/:id", inertHandler).name("users.show");

    return router.compile(createTestServiceContainer());
}

function buildUrlGenerator(router: Router): UrlGenerator
{
    return new UrlGenerator(
        router.namedRouteRegistry(),
        router.controllerActionRouteIndex(),
        new RouteUrlMaterialiser(),
        new UrlSigner(makeEncryptionManager()),
        () => APPLICATION_BASE_URL
    );
}

/**
 * A Redirector over `response`, for the methods that need neither the
 * request nor a session: its request is a plain GET, and reading its session
 * fails loudly, so a test that reached for one by mistake would see it.
 */
function buildRedirector(response: HttpResponse): Redirector
{
    return new Redirector(
        response,
        buildUrlGenerator(buildCompiledRouter()),
        testRequest(new Request(`${APPLICATION_BASE_URL}/current`)),
        (): RequestSession =>
        {
            throw new Error("This Redirector test builds no session.");
        }
    );
}

/**
 * A Redirector for a request to `requestUrl` that names `referer` as the
 * page it came from, for the `back()` cases. With `trustedHosts`, the
 * request carries that allowlist, as `config('http').trustedHosts` sets it.
 */
function buildRedirectorFrom(
    response: HttpResponse,
    referer: string | null,
    options: {
        readonly requestUrl?: string;
        readonly trustedHosts?: readonly string[];
        readonly method?: string;
        readonly allowMethodSpoofing?: boolean;
    } = {}
): Redirector
{
    const bunRequest = new Request(options.requestUrl ?? `${APPLICATION_BASE_URL}/current?step=2`, {
        method: options.method ?? "GET",
        headers: referer === null ? {} : { Referer: referer },
    });
    const request = options.trustedHosts === undefined
        ? testRequest(bunRequest, { allowMethodSpoofing: options.allowMethodSpoofing ?? false })
        : testRequest(bunRequest, {
            trustedProxyResolver: new ForwardedHeaderResolver(TrustedProxyConfiguration.fromConfig({ trustedHosts: [...options.trustedHosts] })),
        });

    return new Redirector(response, buildUrlGenerator(buildCompiledRouter()), request, (): RequestSession =>
    {
        throw new Error("back() needs no session.");
    });
}

/** Where `back({ fallback: "/cart" })` sends a request that came from `referer`. */
function backFrom(referer: string | null, options: Parameters<typeof buildRedirectorFrom>[2] = {}): string | null
{
    return buildRedirectorFrom(new HttpResponse(), referer, options).back({ fallback: "/cart" }).headers.get("Location");
}

/** The request's own URL, as `buildRedirectorFrom()` builds it, named as its own `Referer`. */
const OWN_URL: string = `${APPLICATION_BASE_URL}/current?step=2`;

/** One method and redirect status, and whether a browser answers that redirect by sending the method again. */
type OwnUrlCase = { readonly method: string; readonly status: HttpStatus; readonly browserSendsItAgain: boolean };

const OWN_URL_CASES: readonly OwnUrlCase[] = [
    ...[HttpStatus.MOVED_PERMANENTLY, HttpStatus.FOUND, HttpStatus.SEE_OTHER, HttpStatus.TEMPORARY_REDIRECT, HttpStatus.PERMANENT_REDIRECT]
        .flatMap((status): OwnUrlCase[] => [
            { method: "GET", status: status, browserSendsItAgain: true },
            { method: "HEAD", status: status, browserSendsItAgain: true },
        ]),
    { method: "POST", status: HttpStatus.MOVED_PERMANENTLY, browserSendsItAgain: false },
    { method: "POST", status: HttpStatus.FOUND, browserSendsItAgain: false },
    { method: "POST", status: HttpStatus.SEE_OTHER, browserSendsItAgain: false },
    { method: "POST", status: HttpStatus.TEMPORARY_REDIRECT, browserSendsItAgain: true },
    { method: "POST", status: HttpStatus.PERMANENT_REDIRECT, browserSendsItAgain: true },
    ...["PUT", "PATCH", "DELETE"].flatMap((method): OwnUrlCase[] => [
        { method: method, status: HttpStatus.MOVED_PERMANENTLY, browserSendsItAgain: true },
        { method: method, status: HttpStatus.FOUND, browserSendsItAgain: true },
        { method: method, status: HttpStatus.SEE_OTHER, browserSendsItAgain: false },
        { method: method, status: HttpStatus.TEMPORARY_REDIRECT, browserSendsItAgain: true },
        { method: method, status: HttpStatus.PERMANENT_REDIRECT, browserSendsItAgain: true },
    ]),
];

/** A `Referer` that `back()` must refuse, sending the visitor to the fallback instead. */
type RefusedReferer = { readonly label: string; readonly referer: string };

const REFUSED_REFERERS: readonly RefusedReferer[] = [
    { label: "a protocol-relative URL, which a browser reads as another host", referer: "//evil.test/account" },
    { label: "a backslash variant a browser reads as protocol-relative", referer: "/\\evil.test/account" },
    { label: "a scheme with no slashes, which parses as another host", referer: "https:evil.test/account" },
    { label: "userinfo that names the application before another host", referer: "http://app.test@evil.test/account" },
    { label: "the application's host on another port", referer: "http://app.test:8080/account" },
    { label: "the application's host over another scheme", referer: "https://app.test/account" },
    { label: "the application's host with a trailing dot", referer: "http://app.test./account" },
    { label: "the punycode form of a host spelled with a Cyrillic letter that looks like the application's, as a browser sends it", referer: "http://xn--pp-6kc.test/account" },
    { label: "a subdomain of the application's host", referer: "http://evil.app.test/account" },
    { label: "a blob: URL, whose origin is the application's own", referer: "blob:http://app.test/0f3c" },
    { label: "a javascript: URL", referer: "javascript:alert(document.cookie)" },
    { label: "a data: URL", referer: "data:text/html,<script>alert(1)</script>" },
    { label: "a header that is not a URL at all", referer: "not a url" },
    { label: "an empty header", referer: "" },
];

describe("Redirector", () => {
    let response: HttpResponse;
    let redirector: Redirector;

    beforeEach(() => {
        response = new HttpResponse();
        redirector = buildRedirector(response);
    });

    describe("to(path)", () => {
        test("defaults to a 302 Found redirect with an absolute, same-origin Location", () => {
            // `to` resolves through the UrlGenerator against `app.url`, so the
            // emitted Location is the absolute on-site URL, not the bare path.
            const result = redirector.to("/dashboard");

            expect(result.status).toBe(HttpStatus.FOUND);
            expect(result.status).toBe(302);
            expect(result.headers.get("Location")).toBe("http://app.test/dashboard");
        });

        test("prefixes a path missing its leading slash with the application base URL", () => {
            // The generator's SameOriginPath coercion gives a slash-less path its
            // leading slash, so it still produces a well-formed absolute URL rather
            // than concatenating onto the host with no separator.
            const result = redirector.to("dashboard");

            expect(result.status).toBe(HttpStatus.FOUND);
            expect(result.headers.get("Location")).toBe("http://app.test/dashboard");
        });

        test("preserves a query string already present on the path", () => {
            const result = redirector.to("/search?term=voltis");

            expect(result.status).toBe(HttpStatus.FOUND);
            expect(result.headers.get("Location")).toBe("http://app.test/search?term=voltis");
        });

        test("honours an explicit status override (303 See Other) in place of the default 302", () => {
            // `to` accepts a second status argument; a POST/Redirect/GET flow
            // wants 303 so the browser re-issues the follow-up as a GET.
            const result = redirector.to("/dashboard", HttpStatus.SEE_OTHER);

            expect(result.status).toBe(HttpStatus.SEE_OTHER);
            expect(result.status).toBe(303);
            expect(result.headers.get("Location")).toBe("http://app.test/dashboard");
        });

        test("returns the very same HttpResponse instance it was constructed with", () => {
            // The Redirector mutates and returns the request's response so a
            // handler can `return context.redirect.to(...)` directly — it must
            // never hand back a fresh response that loses queued handler state.
            const result = redirector.to("/dashboard");

            expect(result).toBe(response);
        });

        test("clears any pre-existing response body so a redirect carries no payload", () => {
            // response.redirect() nulls the body; a redirect must not ship a body
            // alongside its Location header.
            response.json({ partial: "handler state" });

            const result = redirector.to("/dashboard");

            expect(result.body).toBeNull();
        });

        test("a later redirect overwrites the Location of an earlier one on the same response", () => {
            // Last-write-wins: redirect() sets (not appends) the Location header,
            // so a second call must not leave two Location values behind.
            redirector.to("/dashboard");
            redirector.to("/users/1");

            expect(response.headers.get("Location")).toBe("http://app.test/users/1");
        });
    });

    describe("to(path) cannot be coerced into an off-site redirect (open-redirect prevention)", () => {
        // The security property context.redirect.to() relies on: it resolves
        // through UrlGenerator.to(), which coerces the path to the application's
        // own origin, so a hostile value can never produce an off-site Location.
        // The full coercion vector matrix is owned by the SameOriginPath and
        // UrlGenerator suites; here we pin that redirect.to() actually delivers a
        // SAME-ORIGIN Location header — the guarantee a browser ultimately sees.

        function locationHost(redirectResult: HttpResponse): string
        {
            return new URL(redirectResult.headers.get("Location") ?? "").host;
        }

        test("a protocol-relative //evil.com collapses to a same-origin path, never a host jump", () => {
            // Used verbatim in a Location header, "//evil.com" would send the
            // browser to evil.com. Coercion collapses the "//" to a single "/", so
            // the redirect target is a path on app.test, not a foreign host.
            const result = redirector.to("//evil.com");

            expect(result.headers.get("Location")).toBe("http://app.test/evil.com");
            expect(locationHost(result)).toBe("app.test");
        });

        test("a backslash variant /\\evil.com (which browsers read as //) is also collapsed to a same-origin path", () => {
            const result = redirector.to("/\\evil.com");

            expect(result.headers.get("Location")).toBe("http://app.test/evil.com");
            expect(locationHost(result)).toBe("app.test");
        });

        test("a scheme-bearing http://evil.com is neutralised into a path segment, never an off-site jump", () => {
            // Prefixing "/" forces path context, so the foreign scheme+host can no
            // longer be parsed as an authority — it becomes an on-site path.
            const result = redirector.to("http://evil.com");

            expect(result.headers.get("Location")).toBe("http://app.test/http://evil.com");
            expect(locationHost(result)).toBe("app.test");
        });

        test("permanent() inherits the same coercion — a hostile path still yields a same-origin 301 Location", () => {
            // permanent() delegates to to(), so the open-redirect guarantee must
            // hold for it too, not only for the 302 path.
            const result = redirector.permanent("//evil.com");

            expect(result.status).toBe(HttpStatus.MOVED_PERMANENTLY);
            expect(result.headers.get("Location")).toBe("http://app.test/evil.com");
            expect(locationHost(result)).toBe("app.test");
        });
    });

    describe("route(name, parameters)", () => {
        test("resolves a parameterless named route to a 302 with the route's absolute URL", () => {
            const result = redirector.route("dashboard");

            expect(result.status).toBe(HttpStatus.FOUND);
            expect(result.headers.get("Location")).toBe("http://app.test/dashboard");
        });

        test("substitutes a path parameter into the named route's Location", () => {
            // users.show is "/users/:id" — the id is interpolated into the path,
            // proving route() drives the materialiser, not a literal lookup.
            const result = redirector.route("users.show", { id: 42 });

            expect(result.status).toBe(HttpStatus.FOUND);
            expect(result.headers.get("Location")).toBe("http://app.test/users/42");
        });

        test("appends a leftover (non-path) parameter as a query string on the Location", () => {
            // `id` is consumed by the path; `tab` has no matching segment, so it
            // is appended as a sorted query parameter.
            const result = redirector.route("users.show", { id: 7, tab: "billing" });

            expect(result.headers.get("Location")).toBe("http://app.test/users/7?tab=billing");
        });

        test("honours an explicit status override on a named-route redirect", () => {
            const result = redirector.route("dashboard", undefined, HttpStatus.MOVED_PERMANENTLY);

            expect(result.status).toBe(HttpStatus.MOVED_PERMANENTLY);
            expect(result.status).toBe(301);
            expect(result.headers.get("Location")).toBe("http://app.test/dashboard");
        });

        test("returns the same HttpResponse instance for a named-route redirect", () => {
            const result = redirector.route("dashboard");

            expect(result).toBe(response);
        });

        describe("when the route name is not registered", () => {
            test("propagates UnknownRouteNameError — and the failure is the unknown-name path, not a parameter error", () => {
                // Pin the SPECIFIC rejection: an unregistered name must surface
                // UnknownRouteNameError from the registry's requireByName, never a
                // MissingRouteParameterError or a silent empty Location. The name
                // in the message proves which lookup failed.
                expect(() => redirector.route("nope.missing")).toThrow(UnknownRouteNameError);

                try
                {
                    redirector.route("nope.missing");
                    throw new Error("unreachable — route() should have thrown UnknownRouteNameError");
                }
                catch (error)
                {
                    expect(error).toBeInstanceOf(UnknownRouteNameError);
                    expect((error as UnknownRouteNameError).routeName).toBe("nope.missing");
                    expect((error as Error).message).toContain("nope.missing");
                    expect((error as Error).message).toContain("No route is registered with the name");
                }
            });

            test("leaves the response untouched (no Location, status unchanged) when the name is unknown", () => {
                // The throw happens during URL resolution, before response.redirect
                // runs — so a failed lookup must not half-mutate the response.
                expect(() => redirector.route("nope.missing")).toThrow(UnknownRouteNameError);

                expect(response.headers.get("Location")).toBeNull();
                expect(response.status).toBe(HttpStatus.OK);
            });
        });

        describe("when a required path parameter is missing", () => {
            test("propagates MissingRouteParameterError naming the missing parameter — not the unknown-name path", () => {
                // users.show needs `id`. Omitting it must surface the
                // MissingRouteParameterError branch (from the materialiser), and
                // crucially NOT the UnknownRouteNameError branch — the route name
                // itself is perfectly valid here.
                expect(() => redirector.route("users.show")).toThrow(MissingRouteParameterError);

                try
                {
                    redirector.route("users.show");
                    throw new Error("unreachable — route() should have thrown MissingRouteParameterError");
                }
                catch (error)
                {
                    expect(error).toBeInstanceOf(MissingRouteParameterError);
                    expect(error).not.toBeInstanceOf(UnknownRouteNameError);
                    expect((error as MissingRouteParameterError).routeName).toBe("users.show");
                    expect((error as MissingRouteParameterError).parameterName).toBe("id");
                    expect((error as Error).message).toContain("'id' parameter");
                }
            });
        });
    });

    describe("away(url)", () => {
        test("sets the Location to the verbatim off-site URL with a 302, never prefixing app.url", () => {
            // away is the explicit off-site escape hatch: the URL is written
            // byte-for-byte, NOT routed through the UrlGenerator. The presence of
            // the foreign scheme+host in the Location, with no "http://app.test"
            // prefix, is the whole point of the method.
            const result = redirector.away("https://external.example.com/oauth/callback");

            expect(result.status).toBe(HttpStatus.FOUND);
            expect(result.headers.get("Location")).toBe("https://external.example.com/oauth/callback");
            expect(result.headers.get("Location")).not.toContain("app.test");
        });

        test("does not prefix an absolute off-site URL even when it looks path-like after the host", () => {
            // Regression guard: away must not accidentally treat the off-site URL
            // as a relative path and prepend the application base.
            const offsiteUrl = "https://payments.example.org/checkout/session/abc123";

            const result = redirector.away(offsiteUrl);

            expect(result.headers.get("Location")).toBe(offsiteUrl);
        });

        test("preserves an off-site URL's own query string and fragment verbatim", () => {
            const offsiteUrl = "https://auth.example.net/login?return=%2Fhome&state=xyz#section";

            const result = redirector.away(offsiteUrl);

            expect(result.headers.get("Location")).toBe(offsiteUrl);
        });

        test("honours an explicit status override on an off-site redirect", () => {
            const result = redirector.away("https://external.example.com/", HttpStatus.SEE_OTHER);

            expect(result.status).toBe(HttpStatus.SEE_OTHER);
            expect(result.headers.get("Location")).toBe("https://external.example.com/");
        });

        test("returns the same HttpResponse instance for an off-site redirect", () => {
            const result = redirector.away("https://external.example.com/");

            expect(result).toBe(response);
        });

        test("writes an empty string Location verbatim without throwing", () => {
            // away does zero validation — it is a pass-through. An empty string is
            // a degenerate but accepted input; the Redirector must not invent a
            // base URL for it the way `to` would for a relative path.
            const result = redirector.away("");

            expect(result.status).toBe(HttpStatus.FOUND);
            expect(result.headers.get("Location")).toBe("");
        });
    });

    describe("permanent(path)", () => {
        test("issues a 301 Moved Permanently with an absolute, same-origin Location", () => {
            // permanent delegates to to() with MOVED_PERMANENTLY, so it inherits
            // the same UrlGenerator resolution — absolute, app.url-based.
            const result = redirector.permanent("/dashboard");

            expect(result.status).toBe(HttpStatus.MOVED_PERMANENTLY);
            expect(result.status).toBe(301);
            expect(result.headers.get("Location")).toBe("http://app.test/dashboard");
        });

        test("is a 301, distinct from the 302 that to() defaults to for the same path", () => {
            // Guards the only behavioural difference between permanent() and to():
            // the status code. Same path → same Location, different status.
            const permanentResult = redirector.permanent("/dashboard");
            const permanentLocation = permanentResult.headers.get("Location");
            const permanentStatus = permanentResult.status;

            const temporaryResponse = new HttpResponse();
            const temporaryRedirector = buildRedirector(temporaryResponse);
            const temporaryResult = temporaryRedirector.to("/dashboard");

            expect(permanentLocation).toBe(temporaryResult.headers.get("Location"));
            expect(permanentStatus).toBe(HttpStatus.MOVED_PERMANENTLY);
            expect(temporaryResult.status).toBe(HttpStatus.FOUND);
        });

        test("prefixes a slash-less path with the application base URL like to() does", () => {
            const result = redirector.permanent("users/1");

            expect(result.status).toBe(HttpStatus.MOVED_PERMANENTLY);
            expect(result.headers.get("Location")).toBe("http://app.test/users/1");
        });

        test("returns the same HttpResponse instance for a permanent redirect", () => {
            const result = redirector.permanent("/dashboard");

            expect(result).toBe(response);
        });
    });

    describe("type-domain edge cases on the resolved Location", () => {
        test("percent-encodes an emoji route parameter (a surrogate pair) into the Location", () => {
            // "🙂".length === 2 (surrogate pair). The generator must percent-encode
            // the value into a valid path segment; the Redirector then carries that
            // encoded URL on Location unchanged.
            const smile = "🙂"; // U+1F642 SLIGHTLY SMILING FACE
            expect(smile.length).toBe(2);

            const result = redirector.route("users.show", { id: smile });

            expect(result.status).toBe(HttpStatus.FOUND);
            expect(result.headers.get("Location")).toBe(
                `http://app.test/users/${encodeURIComponent(smile)}`
            );
            // Sanity: the raw, unescaped surrogate pair must never appear on the wire.
            expect(result.headers.get("Location")).not.toContain(smile);
        });

        test("percent-encodes a route parameter containing a combining mark", () => {
            // "e" + U+0301 COMBINING ACUTE ACCENT — a decomposed "é". The
            // combining code point must be encoded, not emitted raw.
            const decomposedAccent = "é";
            expect(decomposedAccent.length).toBe(2);

            const result = redirector.route("users.show", { id: decomposedAccent });

            expect(result.headers.get("Location")).toBe(
                `http://app.test/users/${encodeURIComponent(decomposedAccent)}`
            );
        });

        test("percent-encodes reserved URL characters in a route parameter so they cannot break the path", () => {
            // A parameter value carrying "/", "?", "#", "&" and a space must be
            // escaped — otherwise it could forge extra path or query structure in
            // the redirect target.
            const hostileValue = "a/b?c#d&e f";

            const result = redirector.route("users.show", { id: hostileValue });

            expect(result.headers.get("Location")).toBe(
                `http://app.test/users/${encodeURIComponent(hostileValue)}`
            );
            // The encoded form contains none of the raw structural characters.
            expect(result.headers.get("Location")).not.toContain("?");
            expect(result.headers.get("Location")).not.toContain("#");
        });

        test("carries a NUL control character in a route parameter as its escape, never as a raw byte", () => {
            // U+0000 NUL written as \x00 keeps the source plain-text. The pinned
            // charCodeAt proves the intended byte; encodeURIComponent renders it
            // as %00 in the Location.
            const valueWithNul = "a\x00b";
            expect(valueWithNul.charCodeAt(1)).toBe(0);

            const result = redirector.route("users.show", { id: valueWithNul });

            expect(result.headers.get("Location")).toBe("http://app.test/users/a%00b");
        });

        test("handles a very long route parameter without truncating the Location", () => {
            const longValue = "x".repeat(4096);

            const result = redirector.route("users.show", { id: longValue });

            expect(result.headers.get("Location")).toBe(`http://app.test/users/${longValue}`);
            expect(result.headers.get("Location")?.length).toBe(
                `http://app.test/users/`.length + 4096
            );
        });

        test("coerces a numeric zero route parameter to '0' rather than dropping it as falsy", () => {
            // Regression: a falsy-but-present value (0) must still be substituted —
            // it is a legitimate id, not an absent parameter.
            const result = redirector.route("users.show", { id: 0 });

            expect(result.headers.get("Location")).toBe("http://app.test/users/0");
        });

        test("coerces a boolean false route parameter to 'false' rather than dropping it", () => {
            const result = redirector.route("users.show", { id: false });

            expect(result.headers.get("Location")).toBe("http://app.test/users/false");
        });
    });

    describe("back() follows the Referer only to this application's own pages", () => {
        test("a page of this application is followed, its query string kept and its fragment dropped", () => {
            expect(backFrom("http://app.test/products?page=2#reviews")).toBe("http://app.test/products?page=2");
        });

        test("the host is compared as the URL parser normalises it, so a change of case is the same origin", () => {
            expect(backFrom("HTTP://APP.TEST/products")).toBe("http://app.test/products");
        });

        test("userinfo in front of the application's own host is dropped: the Location is rebuilt from the path alone", () => {
            expect(backFrom("http://evil.test@app.test/products")).toBe("http://app.test/products");
        });

        for (const refused of REFUSED_REFERERS)
        {
            test(`${refused.label} is refused, and the visitor goes to the fallback`, () => {
                expect(backFrom(refused.referer)).toBe("http://app.test/cart");
            });
        }

        test("with no Referer and no fallback given, the visitor goes to /", () => {
            expect(buildRedirectorFrom(new HttpResponse(), null).back().headers.get("Location")).toBe("http://app.test/");
        });

        // A Referer naming the request's own URL is refused when the browser
        // would answer the redirect by sending the same request again, which
        // would loop, and followed when it would fetch the page with a GET
        // instead, which is how a form posted to the URL it was served from
        // is shown again. Which of the two happens is the Fetch standard's
        // rule: a 303 turns every method but GET and HEAD into a GET, a 301
        // or 302 turns a POST into a GET, and nothing else changes the method.
        for (const ownUrlCase of OWN_URL_CASES)
        {
            const outcome = ownUrlCase.browserSendsItAgain
                ? "is refused, since the browser would send the same request again"
                : "is followed, since the browser fetches the page with a GET";

            test(`on a ${ownUrlCase.method} answered with a ${ownUrlCase.status}, a Referer naming the request's own path and query string ${outcome}`, () => {
                const location = buildRedirectorFrom(new HttpResponse(), OWN_URL, { method: ownUrlCase.method })
                    .back({ fallback: "/cart", status: ownUrlCase.status })
                    .headers.get("Location");

                expect(location).toBe(ownUrlCase.browserSendsItAgain ? "http://app.test/cart" : OWN_URL);
            });
        }

        test("a status that is no redirect at all is treated as one the browser sends again, so the request's own URL is refused", () => {
            for (const status of [HttpStatus.OK, HttpStatus.NOT_FOUND])
            {
                const location = buildRedirectorFrom(new HttpResponse(), OWN_URL, { method: "POST" })
                    .back({ fallback: "/cart", status: status })
                    .headers.get("Location");

                expect(location).toBe("http://app.test/cart");
            }
        });

        test("a method the table does not list follows the Fetch rule: OPTIONS becomes a GET after a 303 and is sent again after a 302", () => {
            const afterSeeOther = buildRedirectorFrom(new HttpResponse(), OWN_URL, { method: "OPTIONS" })
                .back({ fallback: "/cart", status: HttpStatus.SEE_OTHER })
                .headers.get("Location");
            const afterFound = buildRedirectorFrom(new HttpResponse(), OWN_URL, { method: "OPTIONS" })
                .back({ fallback: "/cart", status: HttpStatus.FOUND })
                .headers.get("Location");

            expect(afterSeeOther).toBe(OWN_URL);
            expect(afterFound).toBe("http://app.test/cart");
        });

        test("with no status given the redirect is a 302, so a form's POST to its own URL goes back to the form", () => {
            expect(backFrom(OWN_URL, { method: "POST" })).toBe(OWN_URL);
        });

        // The browser holds the method it sent. A form's POST that the
        // application handles as a PUT is a POST to the browser, which a 302
        // turns into a GET, so the loop rule reads the method that was sent.
        test("a form's POST handled as a PUT is judged by the POST the browser sent: a 302 to its own URL is followed", () => {
            const ownUrlNamingPut = "http://app.test/current?_method=PUT";
            const location = buildRedirectorFrom(new HttpResponse(), ownUrlNamingPut, {
                method: "POST",
                requestUrl: ownUrlNamingPut,
                allowMethodSpoofing: true,
            }).back({ fallback: "/cart" }).headers.get("Location");

            expect(location).toBe(ownUrlNamingPut);
        });

        test("the same path with another query string is a different page, and is followed", () => {
            expect(backFrom("http://app.test/current?step=1")).toBe("http://app.test/current?step=1");
        });

        test("a hostile fallback is coerced to this origin as to() coerces any path", () => {
            const location = buildRedirectorFrom(new HttpResponse(), "//evil.test/").back({ fallback: "//evil.test/phish" }).headers.get("Location");

            expect(location?.startsWith("http://app.test/")).toBe(true);
        });

        test("control characters in the Referer's path never reach the Location raw", () => {
            const location = backFrom("http://app.test/a" + "\x01b" + "\x7Fc") ?? "";

            expect(location.startsWith("http://app.test/")).toBe(true);
            expect([...location].some((character) => (character.codePointAt(0) as number) < 0x20 || character.codePointAt(0) === 0x7f)).toBe(false);
        });

        test("a very long Referer is handled without throwing, and the Location stays on this origin", () => {
            const location = backFrom(`http://app.test/${"a".repeat(100_000)}`) ?? "";

            expect(location.startsWith("http://app.test/")).toBe(true);
            expect(location.length).toBe("http://app.test/".length + 100_000);
        });

        test("honours an explicit status", () => {
            const redirected = buildRedirectorFrom(new HttpResponse(), "http://app.test/products").back({ status: HttpStatus.SEE_OTHER });

            expect(redirected.status).toBe(HttpStatus.SEE_OTHER);
        });

        // The Referer is judged against app.url's origin alone. The host a
        // request names is the client's to set, so it never decides which
        // page counts as this application's, even where a trusted-hosts
        // allowlist names it.
        test("a Referer on the request's own allowlisted host, which is not app.url's, is refused", () => {
            expect(backFrom("http://shop.example.test/products", {
                requestUrl: "http://shop.example.test/current",
                trustedHosts: ["shop.example.test"],
            })).toBe("http://app.test/cart");
        });

        test("a Referer on another allowlisted host is refused", () => {
            expect(backFrom("http://other.example.test/products", {
                requestUrl: "http://shop.example.test/current",
                trustedHosts: ["shop.example.test", "other.example.test"],
            })).toBe("http://app.test/cart");
        });

        test("a Referer on app.url's origin is followed whatever allowlisted host the request named", () => {
            expect(backFrom("http://app.test/products", {
                requestUrl: "http://shop.example.test/current",
                trustedHosts: ["shop.example.test"],
            })).toBe("http://app.test/products");
        });

        test("without a trusted-hosts list, a Referer matching a Host header the client chose is refused", () => {
            expect(backFrom("http://shop.example.test/products", { requestUrl: "http://shop.example.test/current" })).toBe("http://app.test/cart");
        });
    });
});
