import { describe, expect, test } from "bun:test";

import { ExceptionReport } from "@voltis/modules/ExceptionHandling/ExceptionReport";
import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import { HttpExceptionHandler } from "@voltis/modules/Http/ExceptionHandling/HttpExceptionHandler";
import { CsrfOriginException } from "@voltis/modules/Http/Exceptions/CsrfOriginException";
import { CsrfTokenMismatchException } from "@voltis/modules/Http/Exceptions/CsrfTokenMismatchException";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { RouteContext } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { CsrfToken } from "@voltis/modules/Session/Csrf/CsrfToken";
import { CsrfTokenMask } from "@voltis/modules/Session/Csrf/CsrfTokenMask";
import { SessionNotStartedError } from "@voltis/modules/Session/Errors/SessionNotStartedError";
import { SessionMiddleware } from "@voltis/modules/Session/Middleware/SessionMiddleware";
import { VerifyCsrfTokenMiddleware } from "@voltis/modules/Session/Middleware/VerifyCsrfTokenMiddleware";
import { SessionKernelHarness } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import type { SentRequest, SessionKernelHarnessOptions } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import type { SessionBrowser } from "@voltis/modules/Testing/Internal/Session/SessionBrowser";
import { SessionTestWiring } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";

/**
 * `VerifyCsrfTokenMiddleware` is what stops a page on another site from
 * sending a request that changes something with a visitor's session. It
 * runs after the session middleware, checks where a request came from
 * before its token, and refuses with `CsrfOriginException` or
 * `CsrfTokenMismatchException`. These cases drive it through the real
 * kernel over the in-memory session store, and pin: each place a token is
 * read from and each place it never is, each refusal by its class and
 * what it leaves in the store, which answers carry a token, the methods
 * it checks (by the method a request is handled as), sessions turned off,
 * and a route with no session.
 */

const OWN_PAGE = { "Sec-Fetch-Site": "same-origin" } as const;

const CROSS_SITE = { "Sec-Fetch-Site": "cross-site" } as const;

const JSON_REQUEST = { "Content-Type": "application/json", "Accept": "application/json" } as const;

const FORM_REQUEST = { "Content-Type": "application/x-www-form-urlencoded", "Accept": "application/json" } as const;

/** What a disguised token looks like on the wire: 86 characters of base64url. */
const DISGUISE_SHAPE: RegExp = /^[A-Za-z0-9_-]{86}$/u;

/** The store's verbs that only read. Every other verb writes. */
const READING_VERBS: ReadonlySet<string> = new Set(["requireReady", "find"]);

type CsrfRefusal = CsrfOriginException | CsrfTokenMismatchException;

/** A kernel with the CSRF check on its routes, and what it met. */
type CsrfScenario = {
    readonly harness: SessionKernelHarness;

    /** Every CSRF refusal the kernel answered, oldest first. */
    readonly refusals: CsrfRefusal[];

    /** Every `SessionNotStartedError` the kernel answered, oldest first. */
    readonly sessionsNotStarted: SessionNotStartedError[];
};

/**
 * A kernel whose routes run the session middleware and then the CSRF
 * check, as the web group runs them, with the check the harness builds
 * over its wiring's own origin check and settings. An application
 * handler records every refusal and hands it on, so the framework's own
 * answer is the one sent. The routes:
 *
 * - `GET /form` answers the session's token, as a page with a form does;
 * - `GET /csrf-token` makes the session's token and answers nothing, as
 *   a token route does, so the answer's header carries it;
 * - `GET`, `HEAD` and `OPTIONS /page` answer without touching the token;
 * - `POST`, `PUT`, `PATCH` and `DELETE /echo` answer what they were sent;
 * - `DELETE /thing` is reached only as a `DELETE`;
 * - `POST /no-session` runs the CSRF check with no session middleware.
 */
function csrfScenario(options: SessionKernelHarnessOptions = {}): CsrfScenario
{
    const refusals: CsrfRefusal[] = [];
    const sessionsNotStarted: SessionNotStartedError[] = [];

    class RecordingRefusals extends HttpExceptionHandler
    {
        public override report(error: unknown): ExceptionReport
        {
            if (error instanceof CsrfOriginException || error instanceof CsrfTokenMismatchException)
            {
                refusals.push(error);
            }

            if (error instanceof SessionNotStartedError)
            {
                sessionsNotStarted.push(error);
            }

            return ExceptionReport.suppress();
        }
    }

    const harness = SessionKernelHarness.create({
        ...options,
        exceptionHandlers: [{ exceptions: [CsrfOriginException, CsrfTokenMismatchException, SessionNotStartedError], handler: RecordingRefusals }],
    });

    harness.route("GET", "/form", (context) => context.response.json({ token: context.session.csrfToken() })).middleware(VerifyCsrfTokenMiddleware);
    harness.route("GET", "/csrf-token", (context) =>
    {
        context.session.csrfToken();

        return context.response.noContent();
    }).middleware(VerifyCsrfTokenMiddleware);
    harness.route("GET", "/page", answerAccepted).middleware(VerifyCsrfTokenMiddleware);
    harness.router.head("/page", answerAccepted).middleware(SessionMiddleware, VerifyCsrfTokenMiddleware);
    harness.router.options("/page", answerAccepted).middleware(SessionMiddleware, VerifyCsrfTokenMiddleware);

    for (const method of [HttpMethod.POST, HttpMethod.PUT, HttpMethod.PATCH, HttpMethod.DELETE])
    {
        harness.route(method, "/echo", answerAccepted).middleware(VerifyCsrfTokenMiddleware);
    }

    harness.route("DELETE", "/thing", (context) => context.response.json({ deleted: true })).middleware(VerifyCsrfTokenMiddleware);
    harness.plainRoute("POST", "/no-session", answerAccepted).middleware(VerifyCsrfTokenMiddleware);

    return { harness: harness, refusals: refusals, sessionsNotStarted: sessionsNotStarted };
}

function answerAccepted(context: RouteContext): HttpResponse
{
    return context.response.json({ accepted: true });
}

/** A browser that has loaded the form's page from the application, holding the session's cookie and the token the page carried. */
async function browserWithForm(scenario: CsrfScenario): Promise<{ readonly browser: SessionBrowser; readonly token: string }>
{
    const browser = scenario.harness.browser();
    const formPage = await browser.send("/form", { headers: { ...OWN_PAGE, "Accept": "application/json" } });
    const { token } = (await formPage.response.json()) as { readonly token: string };

    return { browser: browser, token: token };
}

async function codeOf(sent: SentRequest): Promise<unknown>
{
    return ((await sent.response.clone().json()) as { readonly code?: unknown }).code;
}

/** The only refusal the scenario met, which must be of `refusalClass`. */
function onlyRefusal<RefusalType extends CsrfRefusal>(
    scenario: CsrfScenario,
    refusalClass: abstract new (...constructorArguments: never[]) => RefusalType
): RefusalType
{
    expect(scenario.refusals).toHaveLength(1);

    const refusal = scenario.refusals[0];

    if ((refusal instanceof refusalClass) === false)
    {
        throw new Error(`The refusal was not the expected class: ${String(refusal)}`);
    }

    return refusal;
}

/** The verbs that changed something in the store, in the order they arrived. */
function storeWritesOf(scenario: CsrfScenario): readonly string[]
{
    return scenario.harness.wiring.driver.calls.map((call) => call.verb).filter((verb) => READING_VERBS.has(verb) === false);
}

function storedTokenOf(scenario: CsrfScenario): string | null
{
    const records = scenario.harness.wiring.driver.storedRecords();

    expect(records).toHaveLength(1);

    return SessionTestWiring.csrfTokenStoredIn(records[0] as (typeof records)[number]);
}

describe("VerifyCsrfTokenMiddleware — a request from one of the application's own pages", () =>
{
    SessionTestWiring.installIsolation();

    test("a POST with no token is refused as a token mismatch that came from the application's own page and carried no token", async () =>
    {
        const scenario = csrfScenario();
        const sent = await scenario.harness.send("/echo", { method: "POST", headers: { ...OWN_PAGE, ...JSON_REQUEST }, body: "{}" });
        const refusal = onlyRefusal(scenario, CsrfTokenMismatchException);

        expect(sent.response.status).toBe(403);
        expect(await codeOf(sent)).toBe("csrf_token_mismatch");
        expect([refusal.isFromOwnPage, refusal.hasSubmittedToken]).toEqual([true, false]);
        expect(refusal.comparedOrigins).toEqual({ secFetchSite: "same-origin", originHeader: null, applicationOrigin: SessionKernelHarness.APPLICATION_URL });
    });

    test("the refusal's answer carries the session's new token, disguised, and its cookie, so the page can send the request again", async () =>
    {
        const scenario = csrfScenario();
        const sent = await scenario.harness.send("/echo", { method: "POST", headers: { ...OWN_PAGE, ...JSON_REQUEST }, body: "{}" });
        const carriedToken = sent.response.headers.get("X-CSRF-Token") ?? "";

        expect(carriedToken).toMatch(DISGUISE_SHAPE);
        expect(CsrfTokenMask.reveal(carriedToken)).toBe(storedTokenOf(scenario));
        expect(sent.sessionSetCookie).not.toBeNull();
    });

    test("the refusal's answer, which carries a token, may be kept by no shared cache and varies on the cookie", async () =>
    {
        const scenario = csrfScenario();
        const sent = await scenario.harness.send("/echo", { method: "POST", headers: { ...OWN_PAGE, ...JSON_REQUEST }, body: "{}" });

        expect(sent.response.headers.get("Cache-Control")).toBe("private, no-store");
        expect(sent.response.headers.get("Vary")).toContain("Cookie");
    });

    test("the same POST sent again with the token the refusal carried passes", async () =>
    {
        const scenario = csrfScenario();
        const browser = scenario.harness.browser();
        const refused = await browser.send("/echo", { method: "POST", headers: { ...OWN_PAGE, ...JSON_REQUEST }, body: "{}" });
        const sentAgain = await browser.send("/echo", {
            method: "POST",
            headers: { ...OWN_PAGE, ...JSON_REQUEST, "X-CSRF-Token": refused.response.headers.get("X-CSRF-Token") ?? "" },
            body: "{}",
        });

        expect(refused.response.status).toBe(403);
        expect(sentAgain.response.status).toBe(200);
        expect(scenario.refusals).toHaveLength(1);
    });

    test("a guest's refused POST stores one session, holding the token and nothing else", async () =>
    {
        const scenario = csrfScenario();

        await scenario.harness.send("/echo", { method: "POST", headers: { ...OWN_PAGE, ...JSON_REQUEST }, body: JSON.stringify({ name: "Ada" }) });

        const records = scenario.harness.wiring.driver.storedRecords();

        expect(records).toHaveLength(1);
        expect(Object.keys(records[0]?.values ?? {})).toEqual(["$csrf_token"]);
        expect(CsrfToken.isWellFormed(records[0]?.values["$csrf_token"])).toBe(true);
    });

    test("a refusal on a session that holds a token keeps that token, so the page's other forms still pass", async () =>
    {
        const scenario = csrfScenario();
        const { browser, token } = await browserWithForm(scenario);
        const tokenBefore = storedTokenOf(scenario);
        const refused = await browser.send("/echo", { method: "POST", headers: { ...OWN_PAGE, ...JSON_REQUEST }, body: "{}" });
        const withTheFormsToken = await browser.send("/echo", { method: "POST", headers: { ...OWN_PAGE, ...JSON_REQUEST, "X-CSRF-Token": token }, body: "{}" });

        expect(refused.response.status).toBe(403);
        expect(storedTokenOf(scenario)).toBe(tokenBefore);
        expect(withTheFormsToken.response.status).toBe(200);
    });

    test("a page that asks the token route first has its first POST accepted, with no refusal", async () =>
    {
        const scenario = csrfScenario();
        const browser = scenario.harness.browser();
        const tokenAnswer = await browser.send("/csrf-token", { headers: { ...OWN_PAGE, "Accept": "application/json" } });
        const firstPost = await browser.send("/echo", {
            method: "POST",
            headers: { ...OWN_PAGE, ...JSON_REQUEST, "X-CSRF-Token": tokenAnswer.response.headers.get("X-CSRF-Token") ?? "" },
            body: "{}",
        });

        expect(tokenAnswer.response.status).toBe(204);
        expect(firstPost.response.status).toBe(200);
        expect(scenario.refusals).toEqual([]);
    });

    test("two loads of a form's page give two different tokens, each a disguise of the one stored token, and each passes as the form's _token field", async () =>
    {
        const scenario = csrfScenario();
        const { browser, token: firstToken } = await browserWithForm(scenario);
        const secondLoad = await browser.send("/form", { headers: { ...OWN_PAGE, "Accept": "application/json" } });
        const { token: secondToken } = (await secondLoad.response.json()) as { readonly token: string };
        const storedToken = storedTokenOf(scenario);
        const statuses: number[] = [];

        for (const formToken of [firstToken, secondToken])
        {
            const posted = await browser.send("/echo", { method: "POST", headers: { ...OWN_PAGE, ...FORM_REQUEST }, body: new URLSearchParams({ _token: formToken, name: "Ada" }).toString() });

            statuses.push(posted.response.status);
        }

        expect(firstToken).not.toBe(secondToken);
        expect([CsrfTokenMask.reveal(firstToken), CsrfTokenMask.reveal(secondToken)]).toEqual([storedToken, storedToken]);
        expect(statuses).toEqual([200, 200]);
    });
});

describe("VerifyCsrfTokenMiddleware — a request from another site", () =>
{
    SessionTestWiring.installIsolation();

    test("a cross-site POST is refused for where it came from, before its token is read, though it carries the session's cookie and its true token", async () =>
    {
        const scenario = csrfScenario();
        const { browser, token } = await browserWithForm(scenario);
        const sent = await browser.send("/echo", { method: "POST", headers: { ...CROSS_SITE, ...JSON_REQUEST, "X-CSRF-Token": token }, body: "{}" });
        const refusal = onlyRefusal(scenario, CsrfOriginException);

        expect(sent.response.status).toBe(403);
        expect(await codeOf(sent)).toBe("csrf_cross_site_request");
        expect(refusal.comparedOrigins).toEqual({ secFetchSite: "cross-site", originHeader: null, applicationOrigin: SessionKernelHarness.APPLICATION_URL });
    });

    test("a cross-site POST from a visitor with no session writes nothing to the store, and its answer carries neither a token nor a cookie", async () =>
    {
        const scenario = csrfScenario();
        const sent = await scenario.harness.send("/echo", { method: "POST", headers: { ...CROSS_SITE, ...JSON_REQUEST }, body: "{}" });

        expect(sent.response.status).toBe(403);
        expect(scenario.harness.wiring.driver.calls).toEqual([]);
        expect(sent.response.headers.get("X-CSRF-Token")).toBeNull();
        expect(sent.sessionSetCookie).toBeNull();
    });

    test("a sibling subdomain is refused like any other site, with the session's cookie and its true token, and is shown no token", async () =>
    {
        const scenario = csrfScenario();
        const { browser, token } = await browserWithForm(scenario);
        const sent = await browser.send("/echo", { method: "POST", headers: { "Sec-Fetch-Site": "same-site", ...JSON_REQUEST, "X-CSRF-Token": token }, body: "{}" });

        expect(sent.response.status).toBe(403);
        expect(onlyRefusal(scenario, CsrfOriginException).comparedOrigins.secFetchSite).toBe("same-site");
        expect(sent.response.headers.get("X-CSRF-Token")).toBeNull();
    });

    test("a Sec-Fetch-Site value the check does not know is refused, same-origin in capitals included", async () =>
    {
        const scenario = csrfScenario();
        const { browser, token } = await browserWithForm(scenario);
        const sent = await browser.send("/echo", { method: "POST", headers: { "Sec-Fetch-Site": "SAME-ORIGIN", ...JSON_REQUEST, "X-CSRF-Token": token }, body: "{}" });

        expect(sent.response.status).toBe(403);
        expect(onlyRefusal(scenario, CsrfOriginException).comparedOrigins.secFetchSite).toBe("SAME-ORIGIN");
    });

    test.each([
        ["an Origin of another site", "http://evil.test"],
        ["an Origin on the application's host that holds a path", `${SessionKernelHarness.APPLICATION_URL}/evil`],
    ])("with no Sec-Fetch-Site, %s is refused though the request carries the session's cookie and its true token", async (_label, originHeader) =>
    {
        const scenario = csrfScenario();
        const { browser, token } = await browserWithForm(scenario);
        const sent = await browser.send("/echo", { method: "POST", headers: { "Origin": originHeader, ...JSON_REQUEST, "X-CSRF-Token": token }, body: "{}" });

        expect(sent.response.status).toBe(403);
        expect(onlyRefusal(scenario, CsrfOriginException).comparedOrigins.originHeader).toBe(originHeader);
    });

    test("a refused request that carries a live session's cookie writes only that session's activity, when it is due, as every request does", async () =>
    {
        const scenario = csrfScenario();
        const seeded = await scenario.harness.wiring.withSession({
            values: { "$csrf_token": CsrfToken.generate() },
            lastActivityAt: SessionTestWiring.FROZEN_AT.minus({ minutes: 10 }),
        });

        scenario.harness.wiring.driver.clearCalls();

        const sent = await scenario.harness.send("/echo", { method: "POST", cookieHeader: seeded.cookieHeader, headers: { ...CROSS_SITE, ...JSON_REQUEST }, body: "{}" });

        expect(sent.response.status).toBe(403);
        expect(storeWritesOf(scenario)).toEqual(["touch"]);
        expect(scenario.harness.wiring.driver.storedRecord(seeded.record.id)?.values).toEqual(seeded.record.values);
    });

    test("a refused request that carries a session's cookie whose activity is not yet due writes nothing at all", async () =>
    {
        const scenario = csrfScenario();
        const seeded = await scenario.harness.wiring.withSession({ values: { "$csrf_token": CsrfToken.generate() } });

        scenario.harness.wiring.driver.clearCalls();

        const sent = await scenario.harness.send("/echo", { method: "POST", cookieHeader: seeded.cookieHeader, headers: { ...CROSS_SITE, ...JSON_REQUEST }, body: "{}" });

        expect(sent.response.status).toBe(403);
        expect(storeWritesOf(scenario)).toEqual([]);
    });
});

describe("VerifyCsrfTokenMiddleware — a request that says nothing of where it came from", () =>
{
    SessionTestWiring.installIsolation();

    test("a POST with no token is refused as a token mismatch that is not marked as from the application's own page", async () =>
    {
        const scenario = csrfScenario();
        const sent = await scenario.harness.send("/echo", { method: "POST", headers: JSON_REQUEST, body: "{}" });
        const refusal = onlyRefusal(scenario, CsrfTokenMismatchException);

        expect(sent.response.status).toBe(403);
        expect(await codeOf(sent)).toBe("csrf_token_mismatch");
        expect([refusal.isFromOwnPage, refusal.hasSubmittedToken]).toEqual([false, false]);
    });

    test("the refusal makes and stores nothing, and its answer carries neither a token nor a cookie", async () =>
    {
        const scenario = csrfScenario();
        const sent = await scenario.harness.send("/echo", { method: "POST", headers: JSON_REQUEST, body: "{}" });

        expect(scenario.harness.wiring.driver.calls).toEqual([]);
        expect(sent.response.headers.get("X-CSRF-Token")).toBeNull();
        expect(sent.sessionSetCookie).toBeNull();
    });

    test("a client that is not a browser passes with the cookie and the token a GET's answer carried", async () =>
    {
        const scenario = csrfScenario();
        const browser = scenario.harness.browser();
        const pageAnswer = await browser.send("/form", { headers: { "Accept": "application/json" } });
        const posted = await browser.send("/echo", {
            method: "POST",
            headers: { ...JSON_REQUEST, "X-CSRF-Token": pageAnswer.response.headers.get("X-CSRF-Token") ?? "" },
            body: "{}",
        });

        expect(posted.response.status).toBe(200);
    });

    test.each([
        ["equal to app.url's", SessionKernelHarness.APPLICATION_URL],
        ["equal to app.url's in another letter case and with its default port written out", "HTTP://APP.TEST:80"],
        ["of null, where the token decides", "null"],
    ])("an Origin %s passes with the session's token", async (_label, originHeader) =>
    {
        const scenario = csrfScenario();
        const { browser, token } = await browserWithForm(scenario);
        const sent = await browser.send("/echo", { method: "POST", headers: { "Origin": originHeader, ...JSON_REQUEST, "X-CSRF-Token": token }, body: "{}" });

        expect(sent.response.status).toBe(200);
        expect(scenario.refusals).toEqual([]);
    });

    test("an Origin of null with no token is refused as a token mismatch, and is shown no token", async () =>
    {
        const scenario = csrfScenario();
        const sent = await scenario.harness.send("/echo", { method: "POST", headers: { "Origin": "null", ...JSON_REQUEST }, body: "{}" });

        expect(sent.response.status).toBe(403);
        expect(onlyRefusal(scenario, CsrfTokenMismatchException).isFromOwnPage).toBe(false);
        expect(sent.response.headers.get("X-CSRF-Token")).toBeNull();
    });
});

describe("VerifyCsrfTokenMiddleware — where the token is read from", () =>
{
    SessionTestWiring.installIsolation();

    test.each([
        ["a URL-encoded form", "application/x-www-form-urlencoded"],
        ["a URL-encoded form whose content type names its charset", "application/x-www-form-urlencoded; charset=utf-8"],
    ])("with no header, the _token field of %s is read", async (_label, contentType) =>
    {
        const scenario = csrfScenario();
        const { browser, token } = await browserWithForm(scenario);
        const sent = await browser.send("/echo", { method: "POST", headers: { ...OWN_PAGE, "Content-Type": contentType, "Accept": "application/json" }, body: new URLSearchParams({ _token: token }).toString() });

        expect(sent.response.status).toBe(200);
    });

    test("with no header, the _token field of a multipart form is read", async () =>
    {
        const scenario = csrfScenario();
        const { browser, token } = await browserWithForm(scenario);
        const form = new FormData();

        form.set("_token", token);
        form.set("name", "Ada");

        // One encoding of the form, so its boundary and its body agree.
        const encoded = new Response(form);
        const sent = await browser.send("/echo", {
            method: "POST",
            headers: { ...OWN_PAGE, "Content-Type": encoded.headers.get("Content-Type") ?? "", "Accept": "application/json" },
            body: await encoded.text(),
        });

        expect(sent.response.status).toBe(200);
    });

    test("the header wins even when it is empty: a form whose _token field holds the session's token is refused as sending no token", async () =>
    {
        const scenario = csrfScenario();
        const { browser, token } = await browserWithForm(scenario);
        const sent = await browser.send("/echo", { method: "POST", headers: { ...OWN_PAGE, ...FORM_REQUEST, "X-CSRF-Token": "" }, body: new URLSearchParams({ _token: token }).toString() });

        expect(sent.response.status).toBe(403);
        expect(onlyRefusal(scenario, CsrfTokenMismatchException).hasSubmittedToken).toBe(false);
    });

    test("the header wins over the form: a wrong token in the header is refused though the form's _token field holds the session's", async () =>
    {
        const scenario = csrfScenario();
        const { browser, token } = await browserWithForm(scenario);
        const wrongToken = CsrfTokenMask.disguise(CsrfToken.generate());
        const sent = await browser.send("/echo", { method: "POST", headers: { ...OWN_PAGE, ...FORM_REQUEST, "X-CSRF-Token": wrongToken }, body: new URLSearchParams({ _token: token }).toString() });

        expect(sent.response.status).toBe(403);
        expect(onlyRefusal(scenario, CsrfTokenMismatchException).hasSubmittedToken).toBe(true);
    });

    test.each([
        ["a JSON body's _token", JSON_REQUEST, (token: string) => JSON.stringify({ _token: token })],
        ["the _token of a body sent as text/plain, as a form can be", { "Content-Type": "text/plain", "Accept": "application/json" }, (token: string) => `_token=${token}`],
        ["the _token of a form body sent with no Content-Type", { "Accept": "application/json" }, (token: string) => new URLSearchParams({ _token: token }).toString()],
    ] as const)("%s is never read", async (_label, headers, buildBody) =>
    {
        const scenario = csrfScenario();
        const { browser, token } = await browserWithForm(scenario);
        const sent = await browser.send("/echo", { method: "POST", headers: { ...OWN_PAGE, ...headers }, body: buildBody(token) });

        expect(sent.response.status).toBe(403);
        expect(onlyRefusal(scenario, CsrfTokenMismatchException).hasSubmittedToken).toBe(false);
    });

    test("a _token in the address's query is never read, so a token never has to ride in an address", async () =>
    {
        const scenario = csrfScenario();
        const { browser, token } = await browserWithForm(scenario);
        const sent = await browser.send(`/echo?_token=${encodeURIComponent(token)}`, { method: "POST", headers: { ...OWN_PAGE, ...JSON_REQUEST }, body: "{}" });

        expect(sent.response.status).toBe(403);
        expect(onlyRefusal(scenario, CsrfTokenMismatchException).hasSubmittedToken).toBe(false);
    });

    test.each([
        ["one character short", (token: string) => token.slice(0, 85)],
        ["one character over", (token: string) => `${token}A`],
        ["with a character outside its alphabet", (token: string) => `+${token.slice(1)}`],
        ["sent twice, as two values joined by a comma", (token: string) => `${token}, ${token}`],
        ["of another session's token", () => CsrfTokenMask.disguise(CsrfToken.generate())],
    ])("a header token %s is refused as an invalid token", async (_label, buildCandidate) =>
    {
        const scenario = csrfScenario();
        const { browser, token } = await browserWithForm(scenario);
        const sent = await browser.send("/echo", { method: "POST", headers: { ...OWN_PAGE, ...JSON_REQUEST, "X-CSRF-Token": buildCandidate(token) }, body: "{}" });

        expect(sent.response.status).toBe(403);
        expect(onlyRefusal(scenario, CsrfTokenMismatchException).hasSubmittedToken).toBe(true);
    });

    test("the session's token sent as it is stored, undisguised, is refused: only a disguise of it passes", async () =>
    {
        const scenario = csrfScenario();
        const { browser } = await browserWithForm(scenario);
        const sent = await browser.send("/echo", { method: "POST", headers: { ...OWN_PAGE, ...JSON_REQUEST, "X-CSRF-Token": storedTokenOf(scenario) ?? "" }, body: "{}" });

        expect(sent.response.status).toBe(403);
        expect(onlyRefusal(scenario, CsrfTokenMismatchException).hasSubmittedToken).toBe(true);
    });

    test.each([
        ["a list", (token: string) => `_token[]=${token}`],
        ["a set of named fields", (token: string) => `_token[value]=${token}`],
    ])("a form whose _token field is %s, not text, is refused though it holds the session's token", async (_label, buildBody) =>
    {
        const scenario = csrfScenario();
        const { browser, token } = await browserWithForm(scenario);
        const sent = await browser.send("/echo", { method: "POST", headers: { ...OWN_PAGE, ...FORM_REQUEST }, body: buildBody(encodeURIComponent(token)) });

        expect(sent.response.status).toBe(403);
        expect(onlyRefusal(scenario, CsrfTokenMismatchException).hasSubmittedToken).toBe(true);
    });
});

describe("VerifyCsrfTokenMiddleware — the methods it checks", () =>
{
    SessionTestWiring.installIsolation();

    test.each([
        [HttpMethod.GET, false],
        [HttpMethod.HEAD, false],
        [HttpMethod.OPTIONS, false],
        [HttpMethod.POST, true],
        [HttpMethod.PUT, true],
        [HttpMethod.PATCH, true],
        [HttpMethod.DELETE, true],
        [HttpMethod.TRACE, true],
        [HttpMethod.CONNECT, true],
    ])("checksMethod(%s) is %p: every method but the three that change nothing is checked", (method, isChecked) =>
    {
        expect(VerifyCsrfTokenMiddleware.checksMethod(method)).toBe(isChecked);
    });

    test.each([HttpMethod.POST, HttpMethod.PUT, HttpMethod.PATCH, HttpMethod.DELETE])("a %s from another site is refused", async (method) =>
    {
        const scenario = csrfScenario();
        const sent = await scenario.harness.send("/echo", { method: method, headers: { ...CROSS_SITE, ...JSON_REQUEST }, body: "{}" });

        expect(sent.response.status).toBe(403);
        expect(onlyRefusal(scenario, CsrfOriginException)).toBeInstanceOf(CsrfOriginException);
    });

    test.each([HttpMethod.GET, HttpMethod.HEAD, HttpMethod.OPTIONS])("a %s from another site with no token passes unchecked", async (method) =>
    {
        const scenario = csrfScenario();
        const sent = await scenario.harness.send("/page", { method: method, headers: CROSS_SITE });

        expect(sent.response.status).toBe(200);
        expect(scenario.refusals).toEqual([]);
    });

    test("a GET from another site is answered without the session's token, though the session holds one", async () =>
    {
        const scenario = csrfScenario();
        const { browser } = await browserWithForm(scenario);
        const sent = await browser.send("/page", { headers: { ...CROSS_SITE, "Accept": "application/json" } });

        expect(sent.response.status).toBe(200);
        expect(sent.response.headers.get("X-CSRF-Token")).toBeNull();
    });

    test("a GET from the application's own page is answered with the session's token in a new disguise", async () =>
    {
        const scenario = csrfScenario();
        const { browser, token } = await browserWithForm(scenario);
        const sent = await browser.send("/page", { headers: { ...OWN_PAGE, "Accept": "application/json" } });
        const carriedToken = sent.response.headers.get("X-CSRF-Token") ?? "";

        expect(carriedToken).toMatch(DISGUISE_SHAPE);
        expect(carriedToken).not.toBe(token);
        expect(CsrfTokenMask.reveal(carriedToken)).toBe(storedTokenOf(scenario));
    });

    test("with method spoofing on, a cross-site form's POST that names DELETE is refused as the DELETE it is handled as", async () =>
    {
        const scenario = csrfScenario({ allowMethodSpoofing: true });
        const sent = await scenario.harness.send("/thing?_method=DELETE", { method: "POST", headers: { ...CROSS_SITE, "Accept": "application/json" } });

        // /thing has only a DELETE route, so a request handled as a POST
        // would be answered 405 by routing, never by the CSRF check.
        expect(sent.response.status).toBe(403);
        expect(sent.context.request.method).toBe(HttpMethod.DELETE);
        expect(onlyRefusal(scenario, CsrfOriginException)).toBeInstanceOf(CsrfOriginException);
    });

    test("with method spoofing on, a POST cannot name GET to pass unchecked", async () =>
    {
        const scenario = csrfScenario({ allowMethodSpoofing: true });
        const sent = await scenario.harness.send("/echo?_method=GET", { method: "POST", headers: { ...CROSS_SITE, "Accept": "application/json" } });

        expect(sent.context.request.method).toBe(HttpMethod.POST);
        expect(sent.response.status).toBe(403);
        expect(onlyRefusal(scenario, CsrfOriginException)).toBeInstanceOf(CsrfOriginException);
    });
});

describe("VerifyCsrfTokenMiddleware — with sessions turned off", () =>
{
    SessionTestWiring.installIsolation();

    const SESSIONS_OFF: SessionKernelHarnessOptions = { session: { enabled: false }, allowMethodSpoofing: true };

    test("a POST from another site is still refused for where it came from", async () =>
    {
        const scenario = csrfScenario(SESSIONS_OFF);
        const sent = await scenario.harness.send("/echo", { method: "POST", headers: { ...CROSS_SITE, ...JSON_REQUEST }, body: "{}" });

        expect(sent.response.status).toBe(403);
        expect(await codeOf(sent)).toBe("csrf_cross_site_request");
        expect(onlyRefusal(scenario, CsrfOriginException)).toBeInstanceOf(CsrfOriginException);
    });

    test("a POST from the application's own page passes with no token, and no token or cookie is sent back", async () =>
    {
        const scenario = csrfScenario(SESSIONS_OFF);
        const sent = await scenario.harness.send("/echo", { method: "POST", headers: { ...OWN_PAGE, ...JSON_REQUEST }, body: JSON.stringify({ name: "Ada" }) });

        expect(sent.response.status).toBe(200);
        expect(sent.response.headers.get("X-CSRF-Token")).toBeNull();
        expect(sent.setCookies).toEqual([]);
    });

    test("a POST that says nothing of where it came from passes, since there is no token to check, and the store is never touched", async () =>
    {
        const scenario = csrfScenario(SESSIONS_OFF);
        const sent = await scenario.harness.send("/echo", { method: "POST", headers: JSON_REQUEST, body: "{}" });

        expect(sent.response.status).toBe(200);
        expect(scenario.harness.wiring.driver.calls).toEqual([]);
    });

    test("with method spoofing on, a cross-site form's POST that names DELETE is refused as the DELETE it is handled as", async () =>
    {
        const scenario = csrfScenario(SESSIONS_OFF);
        const sent = await scenario.harness.send("/thing?_method=DELETE", { method: "POST", headers: { ...CROSS_SITE, "Accept": "application/json" } });

        expect(sent.response.status).toBe(403);
        expect(await codeOf(sent)).toBe("csrf_cross_site_request");
    });

    test("with method spoofing on, the same POST from the application's own page reaches the DELETE route", async () =>
    {
        const scenario = csrfScenario(SESSIONS_OFF);
        const sent = await scenario.harness.send("/thing?_method=DELETE", { method: "POST", headers: { ...OWN_PAGE, "Accept": "application/json" } });

        expect(sent.response.status).toBe(200);
        expect(await sent.response.json()).toEqual({ deleted: true });
    });
});

describe("VerifyCsrfTokenMiddleware — on a route with no session middleware", () =>
{
    SessionTestWiring.installIsolation();

    test("a POST from the application's own page fails with SessionNotStartedError, naming the missing session middleware", async () =>
    {
        const scenario = csrfScenario();
        const sent = await scenario.harness.send("/no-session", { method: "POST", headers: { ...OWN_PAGE, ...JSON_REQUEST }, body: "{}" });

        expect(sent.response.status).toBe(500);
        expect(scenario.sessionsNotStarted.map((error) => error.reason)).toEqual(["no-session-middleware"]);
        expect(scenario.refusals).toEqual([]);
    });

    test("a POST from another site there is refused for where it came from: the origin is checked before a session is needed", async () =>
    {
        const scenario = csrfScenario();
        const sent = await scenario.harness.send("/no-session", { method: "POST", headers: { ...CROSS_SITE, ...JSON_REQUEST }, body: "{}" });

        expect(sent.response.status).toBe(403);
        expect(onlyRefusal(scenario, CsrfOriginException)).toBeInstanceOf(CsrfOriginException);
        expect(scenario.sessionsNotStarted).toEqual([]);
    });
});
