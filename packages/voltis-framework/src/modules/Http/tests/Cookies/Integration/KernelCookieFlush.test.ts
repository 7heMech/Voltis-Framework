import { describe, expect, test } from "bun:test";
import { HttpKernel } from "#voltis/modules/Http/HttpKernel";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import { MiddlewareGlobalRegistry } from "#voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { Router } from "#voltis/modules/Http/Routing/Router";
import { ForwardedHeaderResolver } from "#voltis/modules/Http/TrustedProxy/ForwardedHeaderResolver";
import { CookieManager } from "#voltis/modules/Http/Cookies/CookieManager";
import { Cookie } from "#voltis/modules/Http/Cookies/Cookie";
import { CookieSameSite } from "#voltis/modules/Http/Cookies/Enums/CookieSameSite";
import { DEFAULT_COOKIE_MAX_BYTES } from "#voltis/modules/Http/Cookies/Config/CookieConfig";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { createJsonRequestContext, createRequestContext } from "#voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";
import { ensureTestLoggerBootstrapped } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * Integration coverage for the kernel's cookie flush at response finalisation
 * (`HttpKernel.finaliseResponse` → `flushCookies` → `CookieManager.flush`).
 *
 * These tests drive a real `HttpKernel` end to end — router + route + `handle()`
 * — and assert only OBSERVABLE response state: the `Set-Cookie` header(s) on the
 * returned Bun `Response`, the status, and the body. Nothing reaches into kernel
 * internals, so a regression that broke the flush wiring (e.g. flushing after
 * the HEAD body strip, joining headers with a comma, or letting a flush failure
 * escape as an unhandled rejection) surfaces here as wrong response state.
 *
 * Most cases use `CookieManager.plaintext()` (the no-crypto default the kernel
 * itself falls back to) so no encryption module needs booting; the flush-failure
 * cases construct a manager directly with the settings that make `flush` throw.
 */

// The kernel touches log() on its error / flush-failure paths; a default logger
// must exist or those paths fail with "log() was called before bootstrap".
ensureTestLoggerBootstrapped();

function createKernelWithCookieManager(router: Router, cookieManager: CookieManager): HttpKernel
{
    return new HttpKernel({
        router: router,
        middlewareGlobalRegistry: new MiddlewareGlobalRegistry(),
        corsRequestProcessor: null,
        serviceContainer: createTestServiceContainer(),
        trustedProxyResolver: ForwardedHeaderResolver.disabled(),
        cookieManager: cookieManager,
    });
}

/**
 * A manager identical to the plaintext fallback in every respect EXCEPT the two
 * settings a given failure case needs. Built directly via the constructor because
 * `CookieManager.fromConfig` forces `cryptoEnabled: true` (which would require a
 * booted encryption module), whereas these flush-failure paths fail on
 * validation / size before any crypto is reached.
 */
function createPlaintextManager(overrides: {
    maxBytes?: number;
    onOversize?: "warn" | "throw";
} = {}): CookieManager
{
    return new CookieManager({
        encrypt:    false,
        except:     new Set<string>(),
        defaults: {
            httpOnly:    true,
            secure:      false,
            sameSite:    CookieSameSite.Lax,
            path:        "/",
            domain:      undefined,
            partitioned: false,
        },
        maxBytes:      overrides.maxBytes ?? DEFAULT_COOKIE_MAX_BYTES,
        onOversize:    overrides.onOversize ?? "warn",
        cryptoEnabled: false,
    });
}

/**
 * Asserts the response is the clean, generic 500 the kernel's `flushCookies`
 * catch renders for EVERY flush failure: status 500, no `Set-Cookie` header —
 * the security-relevant part, so a mid-flush failure never leaks a half-written
 * cookie onto the error response — and the framework JSON envelope
 * `{ code: "internal_server_error", message: "500 Internal Server Error" }`.
 *
 * The 500 is rendered NEGOTIATED, like every other error, so this JSON envelope
 * is what a JSON-preferring client receives; callers therefore drive these
 * failures with `createJsonRequestContext`. A browser hitting the same failure
 * gets the HTML error page instead — covered by its own test below.
 *
 * The kernel deliberately collapses every `CookieError` subclass
 * (`CookieTooLargeError`, `InvalidCookiePrefixError`,
 * `InvalidCookieAttributesError`) to the same body, so the body alone cannot
 * say WHICH validation branch fired. Each calling test therefore pins its
 * specific branch by its INPUT (the one attribute combination that can only
 * trip that branch), and this helper pins the shared clean-500 contract.
 */
async function expectCleanFlushFailure(response: Response): Promise<void>
{
    expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
    expect(response.headers.getSetCookie()).toHaveLength(0);

    const body = JSON.parse(await response.text());
    expect(body.code).toBe("internal_server_error");
    expect(body.message).toBe("500 Internal Server Error");
}

describe("HttpKernel cookie flush at response finalisation (integration)", () =>
{
    describe("a handler-queued cookie reaches the response as a Set-Cookie header", () =>
    {
        test("a single response.cookie(name, value) call emits exactly one Set-Cookie header carrying that pair", async () =>
        {
            const router = new Router();
            const kernel = createKernelWithCookieManager(router, CookieManager.plaintext());

            router.get("/set-one", (context) =>
            {
                return context.response.cookie("a", "1").json({ ok: true });
            });
            router.compile(createTestServiceContainer());

            const response = await kernel.handle(createRequestContext("/set-one"));

            const setCookieHeaders = response.headers.getSetCookie();

            expect(setCookieHeaders).toHaveLength(1);
            expect(setCookieHeaders[0]).toContain("a=1");
            expect(response.status).toBe(HttpStatus.OK);
        });

        test("the flushed cookie carries the secure-by-default policy attributes (HttpOnly, SameSite=Lax, Path=/)", async () =>
        {
            // The plaintext fallback resolves the unset attributes to its
            // secure-by-default policy at flush — proving the kernel hands the
            // queued cookie through the manager's attribute merge, not raw.
            const router = new Router();
            const kernel = createKernelWithCookieManager(router, CookieManager.plaintext());

            router.get("/set-defaults", (context) =>
            {
                return context.response.cookie("session", "token").json({ ok: true });
            });
            router.compile(createTestServiceContainer());

            const response = await kernel.handle(createRequestContext("/set-defaults"));
            const header = response.headers.getSetCookie()[0] ?? "";

            expect(header).toContain("session=token");
            expect(header).toContain("HttpOnly");
            expect(header).toContain("SameSite=Lax");
            expect(header).toContain("Path=/");
        });

        test("a builder-form Cookie value object queued via response.cookie(Cookie) reaches the response", async () =>
        {
            // The other cases use the (name, value) overload; this drives the
            // Cookie-object overload through the same flush, proving both
            // queueing shapes funnel to one Set-Cookie emission.
            const router = new Router();
            const kernel = createKernelWithCookieManager(router, CookieManager.plaintext());

            router.get("/builder-cookie", (context) =>
            {
                return context.response
                    .cookie(Cookie.create("flag", "on").plain().sameSite(CookieSameSite.Strict))
                    .json({ ok: true });
            });
            router.compile(createTestServiceContainer());

            const response = await kernel.handle(createRequestContext("/builder-cookie"));
            const header = response.headers.getSetCookie()[0] ?? "";

            expect(response.headers.getSetCookie()).toHaveLength(1);
            expect(header).toContain("flag=on");
            expect(header).toContain("SameSite=Strict");
        });

        test("a value containing unicode and an emoji is percent-encoded on the wire, not emitted raw", async () =>
        {
            // The serializer wraps Bun's Cookie, which percent-encodes any octet
            // outside the cookie-octet set. A raw multi-byte value would produce
            // a malformed Set-Cookie; the encoded form is what must survive the
            // flush. "🙂".length === 2 (a surrogate pair) — exactly the
            // type-domain hazard a naive byte-counting serializer trips over.
            const router = new Router();
            const kernel = createKernelWithCookieManager(router, CookieManager.plaintext());

            router.get("/unicode-cookie", (context) =>
            {
                return context.response.cookie("greeting", "héllo-🙂").json({ ok: true });
            });
            router.compile(createTestServiceContainer());

            const response = await kernel.handle(createRequestContext("/unicode-cookie"));
            const header = response.headers.getSetCookie()[0] ?? "";

            expect(response.headers.getSetCookie()).toHaveLength(1);
            // UTF-8 bytes of "é" (C3 A9) and the emoji (F0 9F 99 82), percent-encoded.
            expect(header).toContain("greeting=h%C3%A9llo-%F0%9F%99%82");
            // The raw multi-byte characters must NOT appear unescaped.
            expect(header).not.toContain("🙂");
        });

        test("an empty-string cookie value flushes as a bare name= pair", async () =>
        {
            // Edge case: an empty value is legal and must serialise to "name="
            // rather than being dropped or treated as an unset cookie.
            const router = new Router();
            const kernel = createKernelWithCookieManager(router, CookieManager.plaintext());

            router.get("/empty-value", (context) =>
            {
                return context.response.cookie("blank", "").json({ ok: true });
            });
            router.compile(createTestServiceContainer());

            const response = await kernel.handle(createRequestContext("/empty-value"));
            const header = response.headers.getSetCookie()[0] ?? "";

            expect(response.headers.getSetCookie()).toHaveLength(1);
            expect(header).toContain("blank=;");
        });

        test("response.expireCookie(name) flushes a Max-Age=0 deletion cookie", async () =>
        {
            // The deletion path queues a plain, empty, Max-Age=0 cookie. It must
            // reach the wire like any other queued cookie so the browser is told
            // to drop the named cookie.
            const router = new Router();
            const kernel = createKernelWithCookieManager(router, CookieManager.plaintext());

            router.get("/expire", (context) =>
            {
                return context.response.expireCookie("session").json({ ok: true });
            });
            router.compile(createTestServiceContainer());

            const response = await kernel.handle(createRequestContext("/expire"));
            const header = response.headers.getSetCookie()[0] ?? "";

            expect(response.headers.getSetCookie()).toHaveLength(1);
            expect(header).toContain("session=;");
            expect(header).toContain("Max-Age=0");
        });
    });

    describe("multiple queued cookies become multiple Set-Cookie headers, never one comma-joined header", () =>
    {
        test("two distinctly-named cookies emit two separate Set-Cookie headers", async () =>
        {
            // Distinct NAMES matter: the jar is last-write-wins keyed by
            // name+path+domain, so two cookies sharing a name would collapse to
            // one. The whole point of this case is that two genuinely distinct
            // cookies survive as two headers.
            const router = new Router();
            const kernel = createKernelWithCookieManager(router, CookieManager.plaintext());

            router.get("/set-two", (context) =>
            {
                context.response.cookie("first", "1");
                context.response.cookie("second", "2");
                return context.response.json({ ok: true });
            });
            router.compile(createTestServiceContainer());

            const response = await kernel.handle(createRequestContext("/set-two"));
            const setCookieHeaders = response.headers.getSetCookie();

            expect(setCookieHeaders).toHaveLength(2);
            expect(setCookieHeaders.some((header) => header.includes("first=1"))).toBe(true);
            expect(setCookieHeaders.some((header) => header.includes("second=2"))).toBe(true);
        });

        test("each Set-Cookie header holds exactly one cookie — they are never folded into a single comma-joined value", async () =>
        {
            // A comma-joined "a=1, b=2" Set-Cookie value is malformed: the comma
            // is legal inside a cookie's own Expires date, so a single folded
            // header is ambiguous to clients. getSetCookie() is the only correct
            // way to read them back; assert each entry carries just its one pair.
            const router = new Router();
            const kernel = createKernelWithCookieManager(router, CookieManager.plaintext());

            router.get("/set-pair", (context) =>
            {
                context.response.cookie("alpha", "x");
                context.response.cookie("beta", "y");
                return context.response.json({ ok: true });
            });
            router.compile(createTestServiceContainer());

            const response = await kernel.handle(createRequestContext("/set-pair"));
            const setCookieHeaders = response.headers.getSetCookie();

            expect(setCookieHeaders).toHaveLength(2);

            for (const header of setCookieHeaders)
            {
                const carriesAlpha = header.includes("alpha=x");
                const carriesBeta = header.includes("beta=y");

                // Exactly one of the two pairs per header — never both folded together.
                expect(carriesAlpha).not.toBe(carriesBeta);
            }
        });

        test("re-queuing the same name+path+domain is last-write-wins, emitting a single Set-Cookie with the final value", async () =>
        {
            // Edge case: two queue calls for the identical identity collapse to
            // one. This guards the jar's de-duplication surviving the flush, so
            // a client never receives two conflicting Set-Cookie headers for one
            // cookie identity.
            const router = new Router();
            const kernel = createKernelWithCookieManager(router, CookieManager.plaintext());

            router.get("/overwrite", (context) =>
            {
                context.response.cookie("token", "stale");
                context.response.cookie("token", "fresh");
                return context.response.json({ ok: true });
            });
            router.compile(createTestServiceContainer());

            const response = await kernel.handle(createRequestContext("/overwrite"));
            const setCookieHeaders = response.headers.getSetCookie();

            expect(setCookieHeaders).toHaveLength(1);
            expect(setCookieHeaders[0]).toContain("token=fresh");
            expect(setCookieHeaders[0]).not.toContain("token=stale");
        });
    });

    describe("the flush runs before the HEAD body strip", () =>
    {
        test("a HEAD request to a cookie-setting route still carries the Set-Cookie header despite having no body", async () =>
        {
            // RFC 9110 §9.3.2: a HEAD response carries the same headers as the
            // GET would but no body. The flush is sequenced before the kernel's
            // HEAD branch, so Set-Cookie rides the header-only response.
            const router = new Router();
            const kernel = createKernelWithCookieManager(router, CookieManager.plaintext());

            router.get("/head-cookie", (context) =>
            {
                return context.response.cookie("h", "1").json({ ok: true });
            });
            router.compile(createTestServiceContainer());

            const response = await kernel.handle(
                createRequestContext("/head-cookie", { method: "HEAD" })
            );

            const setCookieHeaders = response.headers.getSetCookie();

            expect(setCookieHeaders).toHaveLength(1);
            expect(setCookieHeaders[0]).toContain("h=1");

            // The body really was stripped — proving the cookie survived the
            // HEAD path rather than the route simply behaving like a GET.
            expect(await response.text()).toBe("");
        });
    });

    describe("an errored request emits none of its handler's queued cookies", () =>
    {
        test("a handler that queues a cookie and then throws yields an error response with no Set-Cookie header", async () =>
        {
            // The catch block calls context.response.reset(), which discards the
            // jar, so the cookies the handler queued before throwing never reach
            // the wire. This is a security-relevant guarantee: a half-completed
            // handler must not leak a partially-formed session cookie.
            const router = new Router();
            const kernel = createKernelWithCookieManager(router, CookieManager.plaintext());

            router.get("/throw-after-queue", (context) =>
            {
                context.response.cookie("leaked", "should-not-ship");
                throw new Error("Handler failed after queuing a cookie.");
            });
            router.compile(createTestServiceContainer());

            const response = await kernel.handle(createRequestContext("/throw-after-queue"));

            expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
            expect(response.headers.getSetCookie()).toHaveLength(0);
        });
    });

    describe("a flush failure becomes a clean 500 with no partial Set-Cookie header", () =>
    {
        test("an oversize cookie under onOversize:\"throw\" produces a clean 500 (CookieTooLargeError branch — the size budget)", async () =>
        {
            // A tiny maxBytes guarantees the serialised header overflows; with
            // onOversize:"throw" enforceSizeBudget throws CookieTooLargeError
            // mid-flush. This branch is reached only when the header serialises
            // successfully AND overruns the budget — the name/value/attributes
            // are all valid, so no earlier validator can fire instead.
            const router = new Router();
            const oversizeManager = createPlaintextManager({ maxBytes: 8, onOversize: "throw" });
            const kernel = createKernelWithCookieManager(router, oversizeManager);

            router.get("/oversize-cookie", (context) =>
            {
                return context.response.cookie("big", "a-value-comfortably-over-eight-bytes").json({ ok: true });
            });
            router.compile(createTestServiceContainer());

            const response = await kernel.handle(createJsonRequestContext("/oversize-cookie"));

            await expectCleanFlushFailure(response);
        });

        test("a __Host-prefixed cookie without Secure produces a clean 500 (InvalidCookiePrefixError branch — __Host- requires Secure)", async () =>
        {
            // The plaintext manager's default secure:false breaks the __Host-
            // prefix rule. validateResolvedAttributes runs BEFORE the size
            // budget, so this fixture (a tiny, well-under-budget value) can only
            // trip the prefix validator — not the size branch above. That input
            // is what pins WHICH validator fired, since the rendered 500 body is
            // identical across every CookieError subclass.
            const router = new Router();
            const kernel = createKernelWithCookieManager(router, CookieManager.plaintext());

            router.get("/host-prefix-violation", (context) =>
            {
                return context.response.cookie("__Host-session", "token").json({ ok: true });
            });
            router.compile(createTestServiceContainer());

            const response = await kernel.handle(createJsonRequestContext("/host-prefix-violation"));

            await expectCleanFlushFailure(response);
        });

        test("a __Secure-prefixed cookie without Secure produces a clean 500 (InvalidCookiePrefixError branch — __Secure- requires Secure)", async () =>
        {
            // A distinct prefix branch from __Host-: __Secure- demands only
            // Secure (no Path / Domain constraints). The plaintext default
            // secure:false trips it, and Path=/ with no Domain means the __Host-
            // checks above could never be the cause here — pinning the __Secure-
            // arm specifically.
            const router = new Router();
            const kernel = createKernelWithCookieManager(router, CookieManager.plaintext());

            router.get("/secure-prefix-violation", (context) =>
            {
                return context.response.cookie("__Secure-token", "v").json({ ok: true });
            });
            router.compile(createTestServiceContainer());

            const response = await kernel.handle(createJsonRequestContext("/secure-prefix-violation"));

            await expectCleanFlushFailure(response);
        });

        test("a SameSite=None cookie without Secure produces a clean 500 (InvalidCookieAttributesError branch — None requires Secure)", async () =>
        {
            // The FIRST validator in validateResolvedAttributes. The cookie name
            // carries no security prefix and is not partitioned, so only the
            // SameSite=None/!Secure rule can be the cause — the plaintext
            // default secure:false combined with an explicit None trips it.
            const router = new Router();
            const kernel = createKernelWithCookieManager(router, CookieManager.plaintext());

            router.get("/samesite-none-violation", (context) =>
            {
                return context.response
                    .cookie(Cookie.create("xsite", "v").sameSite(CookieSameSite.None))
                    .json({ ok: true });
            });
            router.compile(createTestServiceContainer());

            const response = await kernel.handle(createJsonRequestContext("/samesite-none-violation"));

            await expectCleanFlushFailure(response);
        });

        test("a Partitioned cookie without Secure produces a clean 500 (InvalidCookieAttributesError branch — CHIPS requires Secure)", async () =>
        {
            // The second validator: Partitioned (CHIPS) without Secure. SameSite
            // stays the default Lax (so the None rule cannot fire), the name has
            // no prefix, and secure:false makes Partitioned the only cause —
            // pinning the CHIPS arm, distinct from the SameSite arm above.
            const router = new Router();
            const kernel = createKernelWithCookieManager(router, CookieManager.plaintext());

            router.get("/partitioned-violation", (context) =>
            {
                return context.response
                    .cookie(Cookie.create("chips", "v").partitioned())
                    .json({ ok: true });
            });
            router.compile(createTestServiceContainer());

            const response = await kernel.handle(createJsonRequestContext("/partitioned-violation"));

            await expectCleanFlushFailure(response);
        });

        test("a flush failure on the SECOND cookie leaves the valid first cookie off the response entirely", async () =>
        {
            // The manager builds and validates every header before appending any,
            // so a failure on the second cookie must leave the first one off the
            // response entirely — not a partial single Set-Cookie. With a maxBytes
            // generous enough for the small first cookie but blown by the second,
            // the all-or-nothing flush contract is what this pins.
            const router = new Router();
            const partialManager = createPlaintextManager({ maxBytes: 64, onOversize: "throw" });
            const kernel = createKernelWithCookieManager(router, partialManager);

            router.get("/partial-flush", (context) =>
            {
                context.response.cookie("ok", "1");
                context.response.cookie(
                    "toobig",
                    "this-second-value-is-deliberately-long-enough-to-blow-the-sixty-four-byte-budget"
                );
                return context.response.json({ ok: true });
            });
            router.compile(createTestServiceContainer());

            const response = await kernel.handle(createJsonRequestContext("/partial-flush"));

            await expectCleanFlushFailure(response);
        });

        test("a flush failure on the FIRST cookie aborts the whole flush — a valid later cookie also never ships", async () =>
        {
            // The mirror of the case above: the OFFENDING cookie is queued first,
            // a small valid one second. The all-or-nothing contract must not
            // depend on failure order — neither cookie reaches the wire. Without
            // the build-all-before-append-any design, the second cookie could
            // still be appended after the first threw.
            const router = new Router();
            const partialManager = createPlaintextManager({ maxBytes: 64, onOversize: "throw" });
            const kernel = createKernelWithCookieManager(router, partialManager);

            router.get("/first-fails-flush", (context) =>
            {
                context.response.cookie(
                    "toobig",
                    "this-first-value-is-deliberately-long-enough-to-blow-the-sixty-four-byte-budget"
                );
                context.response.cookie("ok", "1");
                return context.response.json({ ok: true });
            });
            router.compile(createTestServiceContainer());

            const response = await kernel.handle(createJsonRequestContext("/first-fails-flush"));

            await expectCleanFlushFailure(response);
        });

        test("a flush failure on a HEAD request yields a clean 500 with an empty body and no Set-Cookie header", async () =>
        {
            // The flush runs before the HEAD body-strip branch, so a flush
            // failure on a HEAD request still funnels through the same catch:
            // status 500, no Set-Cookie, and the HEAD branch then strips the
            // error body to empty. Proves the failure path is HEAD-aware.
            const router = new Router();
            const oversizeManager = createPlaintextManager({ maxBytes: 8, onOversize: "throw" });
            const kernel = createKernelWithCookieManager(router, oversizeManager);

            router.get("/head-flush-failure", (context) =>
            {
                return context.response.cookie("big", "a-value-comfortably-over-eight-bytes").json({ ok: true });
            });
            router.compile(createTestServiceContainer());

            const response = await kernel.handle(
                createRequestContext("/head-flush-failure", { method: "HEAD" })
            );

            expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
            expect(response.headers.getSetCookie()).toHaveLength(0);
            expect(await response.text()).toBe("");
        });

        test("a browser (Accept: text/html) hitting a flush failure gets the negotiated HTML error page, not JSON", async () =>
        {
            // The negotiation-consistency fix: a cookie-flush failure renders its
            // 500 through the same negotiated path as every other error, so a
            // browser gets the HTML error page (with Vary: Accept) rather than the
            // JSON envelope — and still no Set-Cookie leaks onto the error.
            const router = new Router();
            const oversizeManager = createPlaintextManager({ maxBytes: 8, onOversize: "throw" });
            const kernel = createKernelWithCookieManager(router, oversizeManager);

            router.get("/oversize-cookie-html", (context) =>
            {
                return context.response.cookie("big", "a-value-comfortably-over-eight-bytes").json({ ok: true });
            });
            router.compile(createTestServiceContainer());

            const response = await kernel.handle(
                createRequestContext("/oversize-cookie-html", { headers: { accept: "text/html" } })
            );
            const text = await response.text();

            expect(response.status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
            expect(response.headers.getSetCookie()).toHaveLength(0);
            expect(response.headers.get("content-type")).toContain("text/html");
            // Negotiated errors vary on Accept — signalled to caches like every other 5xx.
            expect(response.headers.get("vary")).toContain("Accept");
            // The HTML page carries the status message; it is not the JSON envelope.
            expect(text).toContain("<h1>500</h1>");
            expect(text).toContain("<p>Internal Server Error</p>");
            expect(text.trimStart().startsWith("{")).toBe(false);
        });
    });

    describe("onOversize:\"warn\" tolerates an over-budget cookie rather than failing the flush", () =>
    {
        test("an oversize cookie under the default onOversize:\"warn\" still flushes to a 200 with its Set-Cookie header", async () =>
        {
            // The same overflow that fails under "throw" must NOT fail under
            // "warn" (the plaintext fallback's default posture): the manager logs
            // and emits the cookie anyway. This pins that the size guard is
            // gated on onOversize and does not block the response by default —
            // the contrast case to the CookieTooLargeError branch above.
            const router = new Router();
            const warnManager = createPlaintextManager({ maxBytes: 8, onOversize: "warn" });
            const kernel = createKernelWithCookieManager(router, warnManager);

            router.get("/oversize-warn", (context) =>
            {
                return context.response.cookie("big", "a-value-comfortably-over-eight-bytes").json({ ok: true });
            });
            router.compile(createTestServiceContainer());

            const response = await kernel.handle(createRequestContext("/oversize-warn"));

            expect(response.status).toBe(HttpStatus.OK);
            expect(response.headers.getSetCookie()).toHaveLength(1);
            expect(response.headers.getSetCookie()[0]).toContain("big=");
        });
    });

    describe("a request that queues nothing finalises without a Set-Cookie header", () =>
    {
        test("a handler that never calls response.cookie() yields a response with zero Set-Cookie headers", async () =>
        {
            // The flush early-returns on an empty queue; the response must not
            // grow a stray Set-Cookie header just because the manager ran.
            const router = new Router();
            const kernel = createKernelWithCookieManager(router, CookieManager.plaintext());

            router.get("/no-cookie", (context) =>
            {
                return context.response.json({ ok: true });
            });
            router.compile(createTestServiceContainer());

            const response = await kernel.handle(createRequestContext("/no-cookie"));

            expect(response.status).toBe(HttpStatus.OK);
            expect(response.headers.getSetCookie()).toHaveLength(0);
        });

        test("a request to an unrouted path finalises as a 404 with no Set-Cookie header", async () =>
        {
            // The not-found path produces a null handler response, so finalisation
            // falls back to context.response and the flush still runs. With no
            // cookie ever queued it must early-return and leave the 404 untouched
            // — the flush must not interfere with the non-matched-route path.
            const router = new Router();
            const kernel = createKernelWithCookieManager(router, CookieManager.plaintext());

            router.get("/exists", (context) =>
            {
                return context.response.json({ ok: true });
            });
            router.compile(createTestServiceContainer());

            const response = await kernel.handle(createRequestContext("/does-not-exist"));

            expect(response.status).toBe(HttpStatus.NOT_FOUND);
            expect(response.headers.getSetCookie()).toHaveLength(0);
        });
    });

    describe("the flush is sequenced before the Date stamp on the success path", () =>
    {
        test("a successful cookie flush still carries the framework's auto-stamped Date header", async () =>
        {
            // flushCookies runs before stampDateHeader in finaliseResponse. A
            // successful flush must not short-circuit the Date stamp, so both the
            // Set-Cookie and the Date header ride the same response.
            const router = new Router();
            const kernel = createKernelWithCookieManager(router, CookieManager.plaintext());

            router.get("/cookie-and-date", (context) =>
            {
                return context.response.cookie("c", "1").json({ ok: true });
            });
            router.compile(createTestServiceContainer());

            const response = await kernel.handle(createRequestContext("/cookie-and-date"));

            expect(response.headers.getSetCookie()).toHaveLength(1);
            expect(response.headers.has("Date")).toBe(true);
        });
    });
});
