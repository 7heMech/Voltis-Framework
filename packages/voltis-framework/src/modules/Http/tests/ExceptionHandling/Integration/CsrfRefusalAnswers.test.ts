import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import type { Context } from "#voltis/modules/Http/Context";
import { DefaultExceptionHandler } from "#voltis/modules/Http/ExceptionHandling/DefaultExceptionHandler";
import { HttpExceptionHandler } from "#voltis/modules/Http/ExceptionHandling/HttpExceptionHandler";
import { CsrfOriginException } from "#voltis/modules/Http/Exceptions/CsrfOriginException";
import { CsrfTokenMismatchException } from "#voltis/modules/Http/Exceptions/CsrfTokenMismatchException";
import type { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { log } from "#voltis/modules/Logging/Helpers/log";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import type { LogRecord } from "#voltis/modules/Logging/LogRecord";
import { CsrfToken } from "#voltis/modules/Session/Csrf/CsrfToken";
import { CsrfTokenMask } from "#voltis/modules/Session/Csrf/CsrfTokenMask";
import { VerifyCsrfTokenMiddleware } from "#voltis/modules/Session/Middleware/VerifyCsrfTokenMiddleware";
import { testContext } from "#voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { installCapturingLogger, recordsCapturedOnChannel } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { SessionBrowser } from "#voltis/modules/Testing/Internal/Session/SessionBrowser";
import { SessionKernelHarness } from "#voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import type { SentRequest, SessionKernelHarnessOptions } from "#voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import { SessionTestWiring } from "#voltis/modules/Testing/Internal/Session/SessionTestWiring";
import { html } from "#voltis/modules/View/Helpers/html";
import { ViewRenderer } from "#voltis/modules/View/Rendering/ViewRenderer";
import { HtmlSanitiser } from "#voltis/modules/View/Sanitisation/HtmlSanitiser";
import type { Template } from "#voltis/modules/View/Template";
import { View } from "#voltis/modules/View/View";

/**
 * What the default exception handler answers when the CSRF check refuses
 * a request, through the real kernel with the real middleware. The
 * answer tells the client only that the token was missing or invalid, or
 * that the request came from another site, as JSON or as the error page.
 * A form sent from one of the application's own pages is sent back to
 * its page with a message instead, keeping what was typed only for a
 * visitor whose session was stored, and never a password or a token.
 * Every refusal is recorded at debug level with what the request said of
 * where it came from, and never with a token.
 */

const OWN_PAGE = { "Sec-Fetch-Site": "same-origin" } as const;

const CROSS_SITE = { "Sec-Fetch-Site": "cross-site" } as const;

const JSON_ACCEPT = { "Accept": "application/json" } as const;

const PAGE_ACCEPT = { "Accept": SessionBrowser.BROWSER_PAGE_ACCEPT } as const;

const FORM_PAGE_ADDRESS: string = `${SessionKernelHarness.APPLICATION_URL}/form`;

/** The message a form is sent back with, under its `_token` field. */
const STALE_FORM_MESSAGE: string = "This page was open for too long before the form was sent. Please send it again.";

const NO_TOKEN_MESSAGE: string = "The request has no CSRF token. Reload the page and try again.";

const INVALID_TOKEN_MESSAGE: string = "The request's CSRF token is invalid or has expired. Reload the page and try again.";

const CROSS_SITE_MESSAGE: string = "The request was sent from another site, so it was refused.";

/** Phrases of the exceptions' own messages, which describe how the check works and are kept on the server. */
const SERVER_DETAIL_PHRASES: readonly string[] = ["X-CSRF-Token", "_token field", "JSON body", "signs in", "session", "subdomain", "origin", "app.url"];

/** The page a form is on: the name and password fields, filled from what was flashed, and the form's message. */
class SignUpFormView extends View
{
    public render(): Template
    {
        return html`
            <form method="post" action="/form">
                <input name="name" value="${ this.old("name") }">
                <input name="password" value="${ this.old("password") }">
                <p id="token-errors">${ this.errors("_token").join(" ") }</p>
            </form>
        `;
    }
}

/**
 * A kernel whose routes run the session middleware and then the CSRF
 * check, as the web group runs them, with the check the harness builds
 * over its wiring's own origin check and settings: `GET /form` shows
 * the form, and `POST /form` and `POST /echo` are what the form and a
 * page's scripts send.
 */
function harnessCheckingCsrf(options: SessionKernelHarnessOptions = {}): SessionKernelHarness
{
    const harness = SessionKernelHarness.create({ viewRenderer: new ViewRenderer(new HtmlSanitiser()), ...options });

    harness.route("GET", "/form", (context) => context.response.view(SignUpFormView)).middleware(VerifyCsrfTokenMiddleware);
    harness.route("GET", "/token", (context) => context.response.json({ token: context.session.csrfToken() })).middleware(VerifyCsrfTokenMiddleware);
    harness.route("POST", "/form", (context) => context.response.json({ accepted: true })).middleware(VerifyCsrfTokenMiddleware);
    harness.route("POST", "/echo", (context) => context.response.json({ accepted: true })).middleware(VerifyCsrfTokenMiddleware);

    return harness;
}

/** A visitor who has loaded a page and so holds a stored session and its token. */
async function visitorWithStoredSession(harness: SessionKernelHarness): Promise<{ readonly browser: SessionBrowser; readonly token: string }>
{
    const browser = harness.browser();
    const tokenAnswer = await browser.send("/token", { headers: { ...OWN_PAGE, ...JSON_ACCEPT } });
    const { token } = (await tokenAnswer.response.json()) as { readonly token: string };

    return { browser: browser, token: token };
}

/** A form's fields as a browser sends them, `_token` among them. */
function typedForm(staleToken: string): string
{
    return new URLSearchParams({
        _token: staleToken,
        name: "Ada Lovelace",
        password: " typed pass word ",
        reset_token: "TYPED-RESET-TOKEN",
        newPassword: "another typed secret",
    }).toString();
}

/** Submits `body` to `POST /form` as a browser's form on the form's page does. */
async function submitFromFormPage(sender: SessionBrowser | SessionKernelHarness, body: string, origin: Record<string, string> = OWN_PAGE): Promise<SentRequest>
{
    return await sender.send("/form", {
        method: "POST",
        body: body,
        headers: { ...origin, ...PAGE_ACCEPT, "Content-Type": "application/x-www-form-urlencoded", "Referer": FORM_PAGE_ADDRESS },
    });
}

function staleToken(): string
{
    return CsrfTokenMask.disguise(CsrfToken.generate());
}

describe("The default handler's answer to a CSRF refusal", () =>
{
    SessionTestWiring.installIsolation();

    test.each([
        ["no token, from the application's own page", OWN_PAGE, null, "csrf_token_mismatch", NO_TOKEN_MESSAGE],
        ["an empty token, which counts as none, from the application's own page", OWN_PAGE, "", "csrf_token_mismatch", NO_TOKEN_MESSAGE],
        ["a token that is not the session's, from the application's own page", OWN_PAGE, "not-a-token", "csrf_token_mismatch", INVALID_TOKEN_MESSAGE],
        ["no token, from a request that says nothing of where it came from", {}, null, "csrf_token_mismatch", NO_TOKEN_MESSAGE],
        ["a request from another site", CROSS_SITE, null, "csrf_cross_site_request", CROSS_SITE_MESSAGE],
    ] as const)("as JSON, for %s, is a 403 with its code and the fixed message alone", async (_label, origin, sentToken, code, message) =>
    {
        const sent = await harnessCheckingCsrf().send("/echo", {
            method: "POST",
            body: "{}",
            headers: { ...origin, ...JSON_ACCEPT, "Content-Type": "application/json", ...(sentToken === null ? {} : { "X-CSRF-Token": sentToken }) },
        });

        expect(sent.response.status).toBe(403);
        expect(await sent.response.json()).toEqual({ code: code, message: `403 ${message}` });
    });

    test.each([
        ["no token, from a request that says nothing of where it came from", {}, null, NO_TOKEN_MESSAGE],
        ["a token that is not the session's, from a request that says nothing of where it came from", {}, "not-a-token", "CSRF token is invalid or has expired. Reload the page and try again."],
        ["a request from another site", CROSS_SITE, null, CROSS_SITE_MESSAGE],
    ] as const)("as a page, for %s, is the 403 error page showing the fixed message", async (_label, origin, sentToken, message) =>
    {
        const sent = await harnessCheckingCsrf().send("/echo", {
            method: "POST",
            body: "{}",
            headers: { ...origin, ...PAGE_ACCEPT, "Content-Type": "application/json", ...(sentToken === null ? {} : { "X-CSRF-Token": sentToken }) },
        });

        expect(sent.response.status).toBe(403);
        expect(sent.response.headers.get("Content-Type")).toContain("text/html");
        expect(await sent.response.text()).toContain(message);
    });

    test.each([
        ["a missing token", {}, null],
        ["an invalid token", {}, "not-a-token"],
        ["a request from another site", CROSS_SITE, null],
    ] as const)("the answer to %s names nothing of how the check works, as JSON and as the page", async (_label, origin, sentToken) =>
    {
        const harness = harnessCheckingCsrf();
        const answers: string[] = [];

        for (const accept of [JSON_ACCEPT, { "Accept": "text/html" }])
        {
            const sent = await harness.send("/echo", {
                method: "POST",
                body: "{}",
                headers: { ...origin, ...accept, "Content-Type": "application/json", ...(sentToken === null ? {} : { "X-CSRF-Token": sentToken }) },
            });

            expect(sent.response.status).toBe(403);
            answers.push(await sent.response.text());
        }

        for (const phrase of SERVER_DETAIL_PHRASES)
        {
            expect([phrase, answers.some((answer) => answer.includes(phrase))]).toEqual([phrase, false]);
        }
    });

    test("a form posted from another site, by a visitor with a stored session, is answered with the 403 page and is never sent back to the form", async () =>
    {
        const harness = harnessCheckingCsrf();
        const { browser, token } = await visitorWithStoredSession(harness);
        const sent = await submitFromFormPage(browser, typedForm(token), CROSS_SITE);

        expect(sent.response.status).toBe(403);
        expect(sent.response.headers.get("Location")).toBeNull();
        expect(await sent.response.text()).toContain(CROSS_SITE_MESSAGE);
    });
});

describe("A form refused for its token, sent back to its page", () =>
{
    SessionTestWiring.installIsolation();

    test("a form from the application's own page, from a visitor with a stored session, is redirected back to the form with a 303", async () =>
    {
        const harness = harnessCheckingCsrf();
        const { browser } = await visitorWithStoredSession(harness);
        const sent = await submitFromFormPage(browser, typedForm(staleToken()));

        expect(sent.response.status).toBe(303);
        expect(sent.response.headers.get("Location")).toBe(FORM_PAGE_ADDRESS);
        expect(sent.response.headers.get("Vary")).toContain("Accept");
    });

    test("the session then holds the form's message and what was typed, without the password, the token fields or the form's _token", async () =>
    {
        const harness = harnessCheckingCsrf();
        const { browser } = await visitorWithStoredSession(harness);
        const sentToken = staleToken();

        await submitFromFormPage(browser, typedForm(sentToken));

        const records = harness.wiring.driver.storedRecords();
        const storedText = JSON.stringify(records[0]?.values);

        expect(records).toHaveLength(1);
        expect(records[0]?.values["$errors"]).toEqual({ _token: [STALE_FORM_MESSAGE] });
        expect(records[0]?.values["$old_input"]).toEqual({ name: "Ada Lovelace" });

        for (const secret of ["typed pass word", "TYPED-RESET-TOKEN", "another typed secret", sentToken])
        {
            expect([secret, storedText.includes(secret)]).toEqual([secret, false]);
        }
    });

    test("the form's page then shows the message and the name, and no password", async () =>
    {
        const harness = harnessCheckingCsrf();
        const { browser } = await visitorWithStoredSession(harness);
        const redirected = await submitFromFormPage(browser, typedForm(staleToken()));
        const page = await (await browser.followRedirect(redirected)).response.text();

        expect(page).toContain(`<p id="token-errors">${STALE_FORM_MESSAGE}</p>`);
        expect(page).toContain("<input name=\"name\" value=\"Ada Lovelace\">");
        expect(page).toContain("<input name=\"password\" value=\"\">");
        expect(page).not.toContain("typed pass word");
    });

    test("a visitor with no stored session is sent back with the message alone: the one session stored holds the message and nothing that was typed", async () =>
    {
        const harness = harnessCheckingCsrf();
        const sent = await submitFromFormPage(harness, typedForm(staleToken()));
        const records = harness.wiring.driver.storedRecords();

        expect(sent.response.status).toBe(303);
        expect(records).toHaveLength(1);
        expect(records[0]?.values["$errors"]).toEqual({ _token: [STALE_FORM_MESSAGE] });
        expect(records[0]?.values["$old_input"]).toBeUndefined();
        expect(JSON.stringify(records[0]?.values)).not.toContain("Ada Lovelace");
    });

    test("the same form from a request that says nothing of where it came from is answered with the 403 page, and stores nothing", async () =>
    {
        const harness = harnessCheckingCsrf();
        const sent = await submitFromFormPage(harness, typedForm(staleToken()), {});

        expect(sent.response.status).toBe(403);
        expect(sent.response.headers.get("Location")).toBeNull();
        expect(harness.wiring.driver.storedRecords()).toEqual([]);
    });
});

describe("The debug record of a CSRF refusal", () =>
{
    SessionTestWiring.installIsolation();

    let transport: CapturingTransport;
    let restoreLogger: () => void;

    beforeEach(() =>
    {
        const capture = installCapturingLogger();

        transport = capture.transport;
        restoreLogger = capture.restore;
        log().setLevel(LogLevel.DEBUG);
    });

    afterEach(() =>
    {
        restoreLogger();
    });

    async function httpRecords(): Promise<readonly LogRecord[]>
    {
        return await recordsCapturedOnChannel(transport, "HTTP");
    }

    test.each([
        [
            "a request from another site",
            { ...CROSS_SITE, "Origin": "http://evil.test" },
            "csrf_cross_site_request",
            "was refused because it was not sent from one of this application's own pages",
            { secFetchSite: "cross-site", originHeader: "http://evil.test", applicationOrigin: SessionKernelHarness.APPLICATION_URL },
        ],
        [
            "a request from the application's own page with no token",
            OWN_PAGE,
            "csrf_token_mismatch",
            "A request from one of this application's own pages carried no CSRF token.",
            { secFetchSite: "same-origin", originHeader: null, applicationOrigin: SessionKernelHarness.APPLICATION_URL, hasSubmittedToken: false },
        ],
        [
            "a request that says nothing of where it came from, with no token",
            {},
            "csrf_token_mismatch",
            "carried no CSRF token, and said nothing of where it came from",
            { secFetchSite: null, originHeader: null, applicationOrigin: SessionKernelHarness.APPLICATION_URL, hasSubmittedToken: false },
        ],
    ] as const)("%s is recorded once, at debug level, with what it said of where it came from", async (_label, origin, code, phrase, comparedFields) =>
    {
        await harnessCheckingCsrf().send("/echo", { method: "POST", body: "{}", headers: { ...origin, ...JSON_ACCEPT, "Content-Type": "application/json" } });

        const records = await httpRecords();

        expect(records).toHaveLength(1);
        expect(records[0]?.level).toBe(LogLevel.DEBUG);
        expect(records[0]?.message).toContain(phrase);
        expect(records[0]?.context).toEqual({ method: "POST", path: "/echo", code: code, ...comparedFields });
    });

    test("a token that is not the session's is recorded as one that was sent, in words and in its field", async () =>
    {
        await harnessCheckingCsrf().send("/echo", { method: "POST", body: "{}", headers: { ...OWN_PAGE, ...JSON_ACCEPT, "Content-Type": "application/json", "X-CSRF-Token": staleToken() } });

        const records = await httpRecords();

        expect(records[0]?.message).toContain("carried a CSRF token that is not the session's current token");
        expect((records[0]?.context as { readonly hasSubmittedToken?: unknown }).hasSubmittedToken).toBe(true);
    });

    test("no record holds a token: not the one sent, not the session's, and not the one the answer carried", async () =>
    {
        const harness = harnessCheckingCsrf();
        const { browser, token } = await visitorWithStoredSession(harness);
        const sentWrongToken = staleToken();
        const crossSite = await browser.send("/echo", { method: "POST", body: "{}", headers: { ...CROSS_SITE, ...JSON_ACCEPT, "Content-Type": "application/json", "X-CSRF-Token": token } });
        const wrongToken = await browser.send("/echo", { method: "POST", body: "{}", headers: { ...OWN_PAGE, ...JSON_ACCEPT, "Content-Type": "application/json", "X-CSRF-Token": sentWrongToken } });
        const formPost = await submitFromFormPage(browser, new URLSearchParams({ _token: sentWrongToken, name: "Ada" }).toString());
        const storedToken = SessionTestWiring.csrfTokenStoredIn(harness.wiring.driver.storedRecords()[0] as Parameters<typeof SessionTestWiring.csrfTokenStoredIn>[0]);
        const loggedText = JSON.stringify((await httpRecords()).map((record) => [record.message, record.context]));
        const tokens = [token, sentWrongToken, storedToken, wrongToken.response.headers.get("X-CSRF-Token"), formPost.response.headers.get("X-CSRF-Token")];

        expect([crossSite.response.status, wrongToken.response.status, formPost.response.status]).toEqual([403, 403, 303]);
        expect((await httpRecords()).length).toBeGreaterThanOrEqual(3);

        for (const loggedToken of tokens)
        {
            expect(typeof loggedToken).toBe("string");
            expect(loggedText.includes(loggedToken as string)).toBe(false);
        }
    });

    test("the record names the request's path without its query, so a token riding in the address is not logged", async () =>
    {
        await harnessCheckingCsrf().send("/echo?token=TOKEN-IN-THE-ADDRESS", { method: "POST", body: "{}", headers: { ...CROSS_SITE, ...JSON_ACCEPT, "Content-Type": "application/json" } });

        const records = await httpRecords();

        expect((records[0]?.context as { readonly path?: unknown }).path).toBe("/echo");
        expect(JSON.stringify(records.map((record) => [record.message, record.context]))).not.toContain("TOKEN-IN-THE-ADDRESS");
    });

    test("a header value of more than 200 code points is cut to its first 200, since the client wrote it", async () =>
    {
        const longOrigin = `http://${"a".repeat(300)}.test`;

        await harnessCheckingCsrf().send("/echo", {
            method: "POST",
            body: "{}",
            headers: { "Sec-Fetch-Site": "x".repeat(250), "Origin": longOrigin, ...JSON_ACCEPT, "Content-Type": "application/json" },
        });

        const context = (await httpRecords())[0]?.context as { readonly secFetchSite: string; readonly originHeader: string };

        expect(context.secFetchSite).toBe("x".repeat(200));
        expect(context.originHeader).toBe(longOrigin.slice(0, 200));
    });

    test("the cut counts code points, so an astral character is kept whole and never split into half a surrogate pair", async () =>
    {
        const context = testContext(new Request(FORM_PAGE_ADDRESS, { method: "POST" }));
        const astralOrigin = "\u{1F642}".repeat(250);

        new DefaultExceptionHandler().report(
            new CsrfOriginException({ secFetchSite: null, originHeader: astralOrigin, applicationOrigin: SessionKernelHarness.APPLICATION_URL }),
            context
        );

        const loggedOrigin = ((await httpRecords())[0]?.context as { readonly originHeader: string }).originHeader;

        expect([...loggedOrigin]).toHaveLength(200);
        expect(loggedOrigin).toBe("\u{1F642}".repeat(200));
    });

    test("the record carries the request's id when the request has one", async () =>
    {
        const sent = await harnessCheckingCsrf({ givesRequestIds: true }).send("/echo", {
            method: "POST",
            body: "{}",
            headers: { ...CROSS_SITE, ...JSON_ACCEPT, "Content-Type": "application/json" },
        });
        const requestId = sent.context.requestId;

        expect(requestId).toEqual(expect.any(String));
        expect((await httpRecords())[0]?.context).toEqual(expect.objectContaining({ requestId: requestId }));
    });

    test("with no usable app.url, a request whose Origin is the application's own is refused, and the record says the application's origin is null", async () =>
    {
        const sent = await harnessCheckingCsrf({ applicationUrl: null }).send("/echo", {
            method: "POST",
            body: "{}",
            headers: { "Origin": SessionKernelHarness.APPLICATION_URL, ...JSON_ACCEPT, "Content-Type": "application/json" },
        });
        const records = await httpRecords();

        expect(sent.response.status).toBe(403);
        expect(records[0]?.message).toContain("'app.url' in config/app.ts is not the address this application is served at");
        expect((records[0]?.context as { readonly applicationOrigin?: unknown }).applicationOrigin).toBeNull();
    });

    test("a refusal writes nothing at error or warning level", async () =>
    {
        const harness = harnessCheckingCsrf();

        await harness.send("/echo", { method: "POST", body: "{}", headers: { ...CROSS_SITE, ...JSON_ACCEPT, "Content-Type": "application/json" } });
        await harness.send("/echo", { method: "POST", body: "{}", headers: { ...OWN_PAGE, ...JSON_ACCEPT, "Content-Type": "application/json" } });

        expect((await httpRecords()).filter((record) => record.level !== LogLevel.DEBUG)).toEqual([]);
    });
});

describe("An application's own handler for a CSRF refusal", () =>
{
    SessionTestWiring.installIsolation();

    test.each([
        ["CsrfOriginException", CsrfOriginException, CROSS_SITE],
        ["CsrfTokenMismatchException", CsrfTokenMismatchException, OWN_PAGE],
    ] as const)("a handler mapped to %s is asked first, and its answer is the one sent", async (_label, exceptionClass, origin) =>
    {
        class OwnRefusalHandler extends HttpExceptionHandler
        {
            public override async render(_error: unknown, context: Context): Promise<HttpResponse | null>
            {
                return context.response.text("handled by the application", 400);
            }
        }

        const harness = harnessCheckingCsrf({ exceptionHandlers: [{ exceptions: [exceptionClass], handler: OwnRefusalHandler }] });
        const sent = await harness.send("/echo", { method: "POST", body: "{}", headers: { ...origin, ...JSON_ACCEPT, "Content-Type": "application/json" } });

        expect([sent.response.status, await sent.response.text()]).toEqual([400, "handled by the application"]);
    });
});
