import { testContext } from "#voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { describe, expect, test } from "bun:test";
import { Context } from "#voltis/modules/Http/Context";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import { HttpScheme } from "#voltis/modules/Http/Enums/HttpScheme";
import { HttpKernel } from "#voltis/modules/Http/HttpKernel";
import type { TrustedProxyConfigShape } from "#voltis/modules/Http/Config/HttpConfig";
import { MiddlewareGlobalRegistry } from "#voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { Router } from "#voltis/modules/Http/Routing/Router";
import { ForwardedHeaderResolver } from "#voltis/modules/Http/TrustedProxy/ForwardedHeaderResolver";
import { TrustedProxyConfiguration } from "#voltis/modules/Http/TrustedProxy/TrustedProxyConfiguration";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { ensureTestLoggerBootstrapped } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * End-to-end coverage of the kernel's forwarded-request firewall —
 * `HttpKernel.enforceForwardedRequestPolicy`, which runs first inside
 * `handle()`. These tests deliberately bypass `createTestHttpKernel`
 * (which hardcodes a disabled resolver) and construct the kernel with a
 * CONFIGURED `ForwardedHeaderResolver`, so the firewall is actually
 * armed. Every rejection is pinned on `body.code` — distinguishing the
 * trusted-host firewall (`untrusted_host`) from the RFC 7239 conflict
 * check (`conflicting_forwarded_headers`) — not merely on the 400 status,
 * because both paths return 400.
 */

const TRUSTED_PROXY_PEER = "127.0.0.1";
const ALLOWLISTED_HOST = "shop.example.com";
const UNTRUSTED_HOST = "evil.example.com";

function buildResolver(httpConfig: TrustedProxyConfigShape): ForwardedHeaderResolver
{
    return new ForwardedHeaderResolver(TrustedProxyConfiguration.fromConfig(httpConfig));
}

function buildKernel(resolver: ForwardedHeaderResolver, router: Router = new Router()): HttpKernel
{
    ensureTestLoggerBootstrapped();

    // compile() is idempotent (it early-returns when already compiled), so
    // compiling here covers the empty no-route routers while leaving an
    // already-compiled router untouched.
    router.compile(createTestServiceContainer());

    return new HttpKernel({
        router: router,
        middlewareGlobalRegistry: new MiddlewareGlobalRegistry(),
        corsRequestProcessor: null,
        serviceContainer: createTestServiceContainer(),
        trustedProxyResolver: resolver,
    });
}

/**
 * Build a request Context as if it arrived from the given socket peer.
 * The URL host becomes the request's `Host` (the direct-connection host),
 * and any forwarded headers are supplied by the caller. `Accept:
 * application/json` is always set so a 400 renders as JSON and the test
 * can read `body.code`.
 */
function buildContext(
    options: {
        readonly path?: string;
        readonly urlHost?: string;
        readonly remoteIp?: string | null;
        readonly scheme?: HttpScheme;
        readonly headers?: Record<string, string>;
        readonly resolver: ForwardedHeaderResolver;
    }
): Context
{
    const path = options.path ?? "/";
    const urlHost = options.urlHost ?? ALLOWLISTED_HOST;
    const headers = new Headers({ Accept: "application/json", ...options.headers });

    return testContext(
        new Request(`https://${urlHost}${path}`, { headers: headers }),
        {
            remoteIp: options.remoteIp ?? null,
            scheme: options.scheme ?? HttpScheme.Https,
            trustedProxyResolver: options.resolver,
        }
    );
}

async function readJson(response: Response): Promise<Record<string, unknown>>
{
    return JSON.parse(await response.text());
}

describe("Forwarded-request firewall through HttpKernel (integration)", () => {
    describe("trusted-host firewall — direct Host header", () => {
        test("a bad direct Host with an allowlist configured is rejected with 400 untrusted_host", async () => {
            // The request's URL host (evil.example.com) becomes the direct
            // `Host` and is NOT in the allowlist [shop.example.com], so the
            // firewall rejects it before routing — even though no proxy is
            // involved (the allowlist alone arms eager validation).
            const resolver = buildResolver({ trustedHosts: ALLOWLISTED_HOST });
            const router = new Router();
            router.get("/dashboard", (context) => context.response.json({ ok: true }));
            router.compile(createTestServiceContainer());

            const kernel = buildKernel(resolver, router);
            const response = await kernel.handle(buildContext({
                path: "/dashboard",
                urlHost: UNTRUSTED_HOST,
                resolver: resolver,
            }));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.BAD_REQUEST);
            expect(body.code).toBe("untrusted_host");
        });

        test("an allowlisted direct Host is NOT rejected — it falls through to routing (404, no route)", async () => {
            // The firewall must let an allowlisted host through. With no
            // route registered for the path, the request reaches the
            // router and produces a 404 — proving the firewall did not
            // short-circuit a legitimate host with a 400.
            const resolver = buildResolver({ trustedHosts: ALLOWLISTED_HOST });
            const kernel = buildKernel(resolver);

            const response = await kernel.handle(buildContext({
                path: "/no-route-here",
                urlHost: ALLOWLISTED_HOST,
                resolver: resolver,
            }));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.NOT_FOUND);
            expect(body.code).toBe("not_found");
        });

        test("an allowlisted direct Host reaches a registered route and gets a 200", async () => {
            // The positive end-to-end path: an allowlisted host on a real
            // route runs the handler and returns its response untouched by
            // the firewall.
            const resolver = buildResolver({ trustedHosts: ALLOWLISTED_HOST });
            const router = new Router();
            router.get("/dashboard", (context) => context.response.json({ ok: true }));
            router.compile(createTestServiceContainer());

            const kernel = buildKernel(resolver, router);
            const response = await kernel.handle(buildContext({
                path: "/dashboard",
                urlHost: ALLOWLISTED_HOST,
                resolver: resolver,
            }));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.OK);
            expect(body.ok).toBe(true);
        });

        test("a wildcard allowlist (*.example.com) accepts a matching subdomain but rejects the apex", async () => {
            // The wildcard form matches strict subdomains only. api.example.com
            // passes; the apex example.com is rejected as untrusted_host —
            // pinning the dot-boundary semantics of the matcher end-to-end.
            const resolver = buildResolver({ trustedHosts: "*.example.com" });
            const kernel = buildKernel(resolver);

            const subdomainResponse = await kernel.handle(buildContext({
                path: "/anything",
                urlHost: "api.example.com",
                resolver: resolver,
            }));
            const subdomainBody = await readJson(subdomainResponse);

            // Allowed host, no route → 404 (firewall let it through).
            expect(subdomainResponse.status).toBe(HttpStatus.NOT_FOUND);
            expect(subdomainBody.code).toBe("not_found");

            const apexResponse = await kernel.handle(buildContext({
                path: "/anything",
                urlHost: "example.com",
                resolver: resolver,
            }));
            const apexBody = await readJson(apexResponse);

            expect(apexResponse.status).toBe(HttpStatus.BAD_REQUEST);
            expect(apexBody.code).toBe("untrusted_host");
        });
    });

    describe("trusted-host firewall — proxied X-Forwarded-Host", () => {
        test("a bad host via a trusted proxy's X-Forwarded-Host is rejected with 400 untrusted_host", async () => {
            // The URL host is the allowlisted shop.example.com, but a
            // trusted peer (127.0.0.1) overrides it with
            // X-Forwarded-Host: evil.example.com. The effective host the
            // firewall validates is the forwarded one, so it rejects.
            const resolver = buildResolver({
                trustedHosts: ALLOWLISTED_HOST,
                trustedProxies: TRUSTED_PROXY_PEER,
            });
            const kernel = buildKernel(resolver);

            const response = await kernel.handle(buildContext({
                path: "/account",
                urlHost: ALLOWLISTED_HOST,
                remoteIp: TRUSTED_PROXY_PEER,
                headers: { "X-Forwarded-Host": UNTRUSTED_HOST },
                resolver: resolver,
            }));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.BAD_REQUEST);
            expect(body.code).toBe("untrusted_host");
        });

        test("an X-Forwarded-Host from an UNTRUSTED peer is ignored — the allowlisted direct host wins (404, not 400)", async () => {
            // Security boundary: a non-trusted peer cannot influence the
            // effective host. The spoofed X-Forwarded-Host: evil.example.com
            // is discarded because 203.0.113.7 is not a configured proxy, so
            // the firewall validates the allowlisted URL host and lets it
            // through to a 404 (no route) — never a 400 untrusted_host.
            const resolver = buildResolver({
                trustedHosts: ALLOWLISTED_HOST,
                trustedProxies: TRUSTED_PROXY_PEER,
            });
            const kernel = buildKernel(resolver);

            const response = await kernel.handle(buildContext({
                path: "/account",
                urlHost: ALLOWLISTED_HOST,
                remoteIp: "203.0.113.7",
                headers: { "X-Forwarded-Host": UNTRUSTED_HOST },
                resolver: resolver,
            }));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.NOT_FOUND);
            expect(body.code).toBe("not_found");
        });

        test("a trusted proxy forwarding an allowlisted X-Forwarded-Host passes the firewall (404, no route)", async () => {
            // The proxy override resolves to an allowlisted host, so the
            // firewall lets it through. With no route the request 404s,
            // proving the forwarded-host path is validated and permitted.
            const resolver = buildResolver({
                trustedHosts: ALLOWLISTED_HOST,
                trustedProxies: TRUSTED_PROXY_PEER,
            });
            const kernel = buildKernel(resolver);

            const response = await kernel.handle(buildContext({
                path: "/no-route",
                urlHost: "internal.lb.local",
                remoteIp: TRUSTED_PROXY_PEER,
                headers: { "X-Forwarded-Host": ALLOWLISTED_HOST },
                resolver: resolver,
            }));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.NOT_FOUND);
            expect(body.code).toBe("not_found");
        });

        test("the trust-all '*' proxies sentinel makes an arbitrary peer trusted, so its bad X-Forwarded-Host is rejected with 400 untrusted_host", async () => {
            // The '*' sentinel trusts whatever peer connects. An ARBITRARY
            // peer (9.9.9.9 — not any specific configured CIDR) is therefore
            // trusted, so its X-Forwarded-Host: evil.example.com overrides the
            // allowlisted URL host and the firewall validates the forwarded
            // value, rejecting it. This exercises the '*' branch of the
            // peer-trust gate end-to-end: if '*' did NOT trust 9.9.9.9 the
            // forwarded host would be discarded and the allowlisted URL host
            // would pass (404), so the 400 untrusted_host pins the sentinel.
            const resolver = buildResolver({
                trustedHosts: ALLOWLISTED_HOST,
                trustedProxies: "*",
            });
            const kernel = buildKernel(resolver);

            const response = await kernel.handle(buildContext({
                path: "/account",
                urlHost: ALLOWLISTED_HOST,
                remoteIp: "9.9.9.9",
                headers: { "X-Forwarded-Host": UNTRUSTED_HOST },
                resolver: resolver,
            }));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.BAD_REQUEST);
            expect(body.code).toBe("untrusted_host");
        });

        test("a trusted proxy's X-Forwarded-Host with an explicit :port has the port stripped before the allowlist match (passes the firewall)", async () => {
            // The allowlist holds the bare host shop.example.com, while the
            // forwarded value carries an explicit port (shop.example.com:8443).
            // The resolver strips the single-colon host:port before the
            // firewall compares against the allowlist, so the port-bearing
            // forwarded host matches and is let through to a 404 (no route).
            // If the port were NOT stripped, "shop.example.com:8443" would
            // miss the allowlist and yield a 400 untrusted_host.
            const resolver = buildResolver({
                trustedHosts: ALLOWLISTED_HOST,
                trustedProxies: TRUSTED_PROXY_PEER,
            });
            const kernel = buildKernel(resolver);

            const response = await kernel.handle(buildContext({
                path: "/no-route",
                urlHost: "internal.lb.local",
                remoteIp: TRUSTED_PROXY_PEER,
                headers: { "X-Forwarded-Host": `${ALLOWLISTED_HOST}:8443` },
                resolver: resolver,
            }));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.NOT_FOUND);
            expect(body.code).toBe("not_found");
        });
    });

    describe("the firewall runs BEFORE routing", () => {
        test("a bad host on a NON-EXISTENT path still produces 400 untrusted_host, not 404", async () => {
            // The firewall is the first thing handle() runs. A request to a
            // path that has no route AND a host outside the allowlist must
            // be rejected by the firewall (400 untrusted_host) — the
            // request never reaches the router's not-found path (404). If
            // routing ran first this would be a 404; pinning untrusted_host
            // proves the ordering.
            const resolver = buildResolver({ trustedHosts: ALLOWLISTED_HOST });
            const router = new Router();
            router.get("/exists", (context) => context.response.json({ ok: true }));
            router.compile(createTestServiceContainer());

            const kernel = buildKernel(resolver, router);
            const response = await kernel.handle(buildContext({
                path: "/this-path-does-not-exist",
                urlHost: UNTRUSTED_HOST,
                resolver: resolver,
            }));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.BAD_REQUEST);
            expect(body.code).toBe("untrusted_host");
        });
    });

    describe("no firewall configured — eager validation is a no-op", () => {
        test("with no allowlist and no RFC 7239 mode, any host passes (no firewall)", async () => {
            // requiresEagerValidation() is false here, so the guard returns
            // immediately. An arbitrary host that would be rejected under an
            // allowlist sails through to a 404 (no route) rather than a 400.
            const resolver = buildResolver({});
            const kernel = buildKernel(resolver);

            const response = await kernel.handle(buildContext({
                path: "/anything",
                urlHost: UNTRUSTED_HOST,
                resolver: resolver,
            }));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.NOT_FOUND);
            expect(body.code).toBe("not_found");
        });

        test("with no allowlist, a request to a registered route runs the handler normally", async () => {
            // Confirms the no-op guard does not interfere with normal
            // dispatch even for a host that has no allowlist backing it.
            const resolver = buildResolver({});
            const router = new Router();
            router.get("/widgets", (context) => context.response.json({ widgets: [] }));
            router.compile(createTestServiceContainer());

            const kernel = buildKernel(resolver, router);
            const response = await kernel.handle(buildContext({
                path: "/widgets",
                urlHost: UNTRUSTED_HOST,
                resolver: resolver,
            }));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.OK);
            expect(body.widgets).toEqual([]);
        });

        test("a whitespace-only trustedHosts ('  ,  ') normalises to zero patterns and silently disarms the firewall", async () => {
            // Security-relevant operator typo: trustedHosts that is all
            // whitespace and commas splits to no usable patterns, so
            // hasTrustedHostAllowlist is false and requiresEagerValidation is
            // false — the firewall does NOT run and an arbitrary host sails
            // through to a 404 (no route), exactly as if no allowlist were
            // configured. This pins that an empty-after-trim allowlist is
            // indistinguishable from "no firewall" rather than a fail-closed
            // deny-all: an operator who fat-fingers the value gets a wide-open
            // firewall, not a locked-down one.
            const resolver = buildResolver({ trustedHosts: "  ,  " });
            expect(resolver.hasTrustedHostAllowlist).toBe(false);
            expect(resolver.requiresEagerValidation()).toBe(false);

            const kernel = buildKernel(resolver);
            const response = await kernel.handle(buildContext({
                path: "/anything",
                urlHost: UNTRUSTED_HOST,
                resolver: resolver,
            }));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.NOT_FOUND);
            expect(body.code).toBe("not_found");
        });

        test("a disabled resolver never arms the firewall — even an arbitrary host passes", async () => {
            // ForwardedHeaderResolver.disabled() trusts no proxies and has
            // no allowlist, so requiresEagerValidation() is false. The
            // firewall is fully bypassed and an arbitrary host reaches
            // routing (404, no route).
            const kernel = buildKernel(ForwardedHeaderResolver.disabled());

            const response = await kernel.handle(buildContext({
                path: "/anything",
                urlHost: UNTRUSTED_HOST,
                resolver: ForwardedHeaderResolver.disabled(),
            }));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.NOT_FOUND);
            expect(body.code).toBe("not_found");
        });
    });

    describe("RFC 7239 mode — conflicting forwarded headers", () => {
        test("a trusted peer sending BOTH Forwarded and a legacy X-Forwarded-* is rejected with 400 conflicting_forwarded_headers", async () => {
            // RFC 7239 mode is a contract: the edge sends Forwarded and
            // strips the legacy family. A trusted peer carrying both is
            // ambiguous and rejected. Pinned on conflicting_forwarded_headers
            // specifically — NOT untrusted_host — to prove the conflict
            // check fired, not the host firewall.
            const resolver = buildResolver({
                useForwardedHeader: true,
                trustedProxies: TRUSTED_PROXY_PEER,
            });
            const kernel = buildKernel(resolver);

            const response = await kernel.handle(buildContext({
                path: "/api",
                urlHost: ALLOWLISTED_HOST,
                remoteIp: TRUSTED_PROXY_PEER,
                headers: {
                    "Forwarded": "for=203.0.113.9;proto=https",
                    "X-Forwarded-For": "203.0.113.9",
                },
                resolver: resolver,
            }));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.BAD_REQUEST);
            expect(body.code).toBe("conflicting_forwarded_headers");
        });

        test("the conflict check fires BEFORE the host check — both a conflict and a bad host yield conflicting_forwarded_headers", async () => {
            // Ordering pin: the request carries both an RFC 7239 conflict
            // AND a host outside the allowlist. enforceForwardedRequestPolicy
            // checks the conflict first, so the rejection code must be
            // conflicting_forwarded_headers, never untrusted_host. If the
            // host check ran first this would be untrusted_host; asserting
            // the conflict code proves the ordering.
            const resolver = buildResolver({
                useForwardedHeader: true,
                trustedHosts: ALLOWLISTED_HOST,
                trustedProxies: TRUSTED_PROXY_PEER,
            });
            const kernel = buildKernel(resolver);

            const response = await kernel.handle(buildContext({
                path: "/api",
                urlHost: UNTRUSTED_HOST,
                remoteIp: TRUSTED_PROXY_PEER,
                headers: {
                    "Forwarded": "for=203.0.113.9;host=evil.example.com",
                    "X-Forwarded-Host": UNTRUSTED_HOST,
                },
                resolver: resolver,
            }));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.BAD_REQUEST);
            expect(body.code).toBe("conflicting_forwarded_headers");
        });

        test("in RFC 7239 mode, only the Forwarded header (no legacy X-Forwarded-*) is NOT a conflict", async () => {
            // The clean RFC 7239 case: a trusted edge sends Forwarded alone.
            // No conflict fires, and with no allowlist the request reaches
            // routing (404, no route) rather than a 400.
            const resolver = buildResolver({
                useForwardedHeader: true,
                trustedProxies: TRUSTED_PROXY_PEER,
            });
            const kernel = buildKernel(resolver);

            const response = await kernel.handle(buildContext({
                path: "/api",
                urlHost: ALLOWLISTED_HOST,
                remoteIp: TRUSTED_PROXY_PEER,
                headers: { "Forwarded": "for=203.0.113.9;proto=https" },
                resolver: resolver,
            }));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.NOT_FOUND);
            expect(body.code).toBe("not_found");
        });

        test("in RFC 7239 mode with no conflict, a Forwarded host outside the allowlist still hits the host check (400 untrusted_host)", async () => {
            // Ordering complement: when there is NO conflict to short-circuit,
            // the host firewall must still run in RFC 7239 mode. A trusted
            // peer sends ONLY Forwarded (no legacy X-Forwarded-*), so the
            // conflict check passes; the Forwarded host=evil.example.com is
            // honoured as the effective host and rejected because it is
            // outside the allowlist. Pinned on untrusted_host (NOT
            // conflicting_forwarded_headers) to prove the host check is
            // reached in RFC 7239 mode rather than being bypassed when no
            // conflict fires.
            const resolver = buildResolver({
                useForwardedHeader: true,
                trustedHosts: ALLOWLISTED_HOST,
                trustedProxies: TRUSTED_PROXY_PEER,
            });
            const kernel = buildKernel(resolver);

            const response = await kernel.handle(buildContext({
                path: "/api",
                urlHost: "internal.lb.local",
                remoteIp: TRUSTED_PROXY_PEER,
                headers: { "Forwarded": `for=203.0.113.9;host=${UNTRUSTED_HOST}` },
                resolver: resolver,
            }));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.BAD_REQUEST);
            expect(body.code).toBe("untrusted_host");
        });

        test("a conflict from an UNTRUSTED peer is NOT rejected — the conflict check only sees trusted peers", async () => {
            // The conflict detection is gated on peer trust (it lives behind
            // the resolver's trusted branch). An untrusted peer sending both
            // headers cannot trigger the firewall — the headers are simply
            // ignored, and with no allowlist the request reaches routing
            // (404). This proves an attacker on an open port cannot force a
            // 400 by sending contradictory forwarded headers.
            const resolver = buildResolver({
                useForwardedHeader: true,
                trustedProxies: TRUSTED_PROXY_PEER,
            });
            const kernel = buildKernel(resolver);

            const response = await kernel.handle(buildContext({
                path: "/api",
                urlHost: ALLOWLISTED_HOST,
                remoteIp: "203.0.113.50",
                headers: {
                    "Forwarded": "for=203.0.113.9;proto=https",
                    "X-Forwarded-For": "203.0.113.9",
                },
                resolver: resolver,
            }));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.NOT_FOUND);
            expect(body.code).toBe("not_found");
        });

        test("with RFC 7239 mode but NO allowlist, a conflicting request still 400s on the conflict alone", async () => {
            // RFC 7239 mode arms eager validation on its own (no allowlist
            // needed). A trusted peer sending both header families is still
            // rejected with conflicting_forwarded_headers — the conflict
            // path does not depend on a host allowlist being configured.
            const resolver = buildResolver({
                useForwardedHeader: true,
                trustedProxies: TRUSTED_PROXY_PEER,
            });
            const kernel = buildKernel(resolver);

            const response = await kernel.handle(buildContext({
                path: "/api",
                urlHost: ALLOWLISTED_HOST,
                remoteIp: TRUSTED_PROXY_PEER,
                headers: {
                    "Forwarded": "for=203.0.113.9",
                    "X-Forwarded-Proto": "https",
                },
                resolver: resolver,
            }));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.BAD_REQUEST);
            expect(body.code).toBe("conflicting_forwarded_headers");
        });
    });

    describe("edge cases", () => {
        test("an arbitrary direct Host outside the allowlist is rejected with 400 untrusted_host", async () => {
            // A request whose effective host is not in the allowlist must
            // fail closed. The matcher never permits an unlisted host, so a
            // perfectly ordinary host like localhost — which is simply not on
            // the [shop.example.com] allowlist — is rejected with
            // untrusted_host, the same as any other unlisted host.
            const resolver = buildResolver({ trustedHosts: ALLOWLISTED_HOST });
            const kernel = buildKernel(resolver);

            const response = await kernel.handle(buildContext({
                path: "/anything",
                urlHost: "localhost",
                resolver: resolver,
            }));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.BAD_REQUEST);
            expect(body.code).toBe("untrusted_host");
        });

        test("host matching is case-insensitive — an upper-case Host matching the allowlist passes", async () => {
            // DNS hosts are case-insensitive. SHOP.EXAMPLE.COM matches the
            // allowlisted shop.example.com, so the firewall lets it through
            // to a 404 (no route) rather than rejecting it as untrusted.
            const resolver = buildResolver({ trustedHosts: ALLOWLISTED_HOST });
            const kernel = buildKernel(resolver);

            const response = await kernel.handle(buildContext({
                path: "/anything",
                urlHost: "SHOP.EXAMPLE.COM",
                resolver: resolver,
            }));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.NOT_FOUND);
            expect(body.code).toBe("not_found");
        });

        test("a wildcard near-miss host that omits the dot boundary is rejected (the dot-boundary defence)", async () => {
            // Regression: wildcard dot-boundary bypass. With a wildcard
            // allowlist *.example.com (stored internally as the suffix
            // ".example.com"), evilexample.com ENDS WITH "example.com" but
            // has NO dot before it, so it is not a strict subdomain and must
            // be rejected. The wildcard form is what engages the suffix /
            // dot-boundary logic — an exact pattern would never exercise it —
            // so deleting the leading-dot requirement in TrustedHostMatcher
            // would let evilexample.com through and break this case.
            const resolver = buildResolver({ trustedHosts: "*.example.com" });
            const kernel = buildKernel(resolver);

            const response = await kernel.handle(buildContext({
                path: "/anything",
                urlHost: "evilexample.com",
                resolver: resolver,
            }));
            const body = await readJson(response);

            expect(response.status).toBe(HttpStatus.BAD_REQUEST);
            expect(body.code).toBe("untrusted_host");
        });
    });
});
