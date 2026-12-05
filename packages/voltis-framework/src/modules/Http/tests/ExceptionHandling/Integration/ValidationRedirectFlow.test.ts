import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import { HttpExceptionHandler } from "@voltis/modules/Http/ExceptionHandling/HttpExceptionHandler";
import { CsrfTokenMismatchException } from "@voltis/modules/Http/Exceptions/CsrfTokenMismatchException";
import { ValidationFailureRedirect } from "@voltis/modules/Http/ExceptionHandling/ValidationFailureRedirect";
import type { Context } from "@voltis/modules/Http/Context";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { RequestAbortBroker } from "@voltis/modules/Http/RequestAbortBroker";
import { log } from "@voltis/modules/Logging/Helpers/log";
import { LogLevel } from "@voltis/modules/Logging/LogLevel";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { SessionMiddleware } from "@voltis/modules/Session/Middleware/SessionMiddleware";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { createTestHttpKernel } from "@voltis/modules/Testing/Internal/Http/HttpKernelTestHelpers";
import { flushTestLogger, installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { SessionBrowser } from "@voltis/modules/Testing/Internal/Session/SessionBrowser";
import { SessionKernelHarness } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import type { SentRequest } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import { SessionTestWiring } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";
import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";
import { html } from "@voltis/modules/View/Helpers/html";
import { ViewRenderer } from "@voltis/modules/View/Rendering/ViewRenderer";
import { HtmlSanitiser } from "@voltis/modules/View/Sanitisation/HtmlSanitiser";
import type { Template } from "@voltis/modules/View/Template";
import { View } from "@voltis/modules/View/View";

/**
 * When a form a browser submitted fails validation on a route with a
 * session, the default handler answers with a 303 back to the form,
 * with the errors and the input flashed, so the form shows both. Every
 * other failed validation keeps its 422. The input is read before
 * anything is flashed, flashed only within a byte budget, and never
 * includes a password or a file. Each way the redirect is reduced is
 * logged at debug, by a sentence only that way writes. A form refused
 * for its CSRF token is sent back by the same redirect, and its records
 * open with that refusal's own words.
 */
const BROWSER_ACCEPT = SessionBrowser.BROWSER_PAGE_ACCEPT;
const BUDGET = ValidationFailureRedirect.MAXIMUM_FLASHED_INPUT_BYTES;
const FAILURE = { email: ["The email field is required."] };

class SubscribeFormView extends View
{
    public render(): Template
    {
        return html`<form><input name="email" value="${ this.old("email") }"><input name="name" value="${ this.old("name") }"><input name="password" value="${ this.old("password") }"><input name="Password" value="${ this.old("Password") }"><i>${ this.old("long").length }</i>${ this.errors("email").map((message) => html`<b>${ message }</b>`) }</form>`;
    }
}

/** A harness whose /subscribe shows the form on GET and fails validation on every other method. */
function subscribeHarness(): SessionKernelHarness
{
    const harness = SessionKernelHarness.create({ viewRenderer: new ViewRenderer(new HtmlSanitiser()), allowMethodSpoofing: true });

    harness.route("GET", "/subscribe", (context) => context.response.view(SubscribeFormView));

    for (const method of ["POST", "PUT", "PATCH", "DELETE"])
    {
        harness.route(method, "/subscribe", () =>
        {
            throw new ValidationException(FAILURE);
        });
    }

    harness.plainRoute("POST", "/no-session", () =>
    {
        throw new ValidationException(FAILURE);
    });

    return harness;
}

/**
 * A harness whose `POST /subscribe` refuses the form for its CSRF token,
 * as the CSRF check refuses a form sent from one of the application's own
 * pages, and whose `GET /subscribe` shows the form.
 */
function staleFormHarness(): SessionKernelHarness
{
    const harness = SessionKernelHarness.create({ viewRenderer: new ViewRenderer(new HtmlSanitiser()) });

    harness.route("GET", "/subscribe", (context) => context.response.view(SubscribeFormView));
    harness.route("POST", "/subscribe", () =>
    {
        throw new CsrfTokenMismatchException({
            isFromOwnPage: true,
            hasSubmittedToken: true,
            comparedOrigins: { secFetchSite: "same-origin", originHeader: null, applicationOrigin: SessionKernelHarness.APPLICATION_URL },
        });
    });

    return harness;
}

function formBody(fields: Readonly<Record<string, string>>): string
{
    return new URLSearchParams(fields).toString();
}

/** Submits to `path` as a browser's form does, unless `options` says otherwise; a `body` of `null` sends none. */
async function submit(harness: SessionKernelHarness, path: string, options: { readonly method?: string; readonly accept?: string; readonly body?: string | null; readonly contentType?: string } = {}): Promise<SentRequest>
{
    return await harness.send(path, {
        method: options.method ?? "POST",
        ...(options.body === null ? {} : { body: options.body ?? formBody({ email: "" }) }),
        headers: {
            "Accept": options.accept ?? BROWSER_ACCEPT,
            "Content-Type": options.contentType ?? "application/x-www-form-urlencoded",
            "Referer": `${SessionKernelHarness.APPLICATION_URL}/subscribe`,
        },
    });
}

describe("the redirect back to a form that failed validation", () =>
{
    SessionTestWiring.installIsolation();

    let transport: CapturingTransport;
    let restoreLogger: () => void;

    beforeEach(() =>
    {
        const capture = installCapturingLogger();

        transport = capture.transport;
        restoreLogger = capture.restore;
        // The ways the redirect is reduced are logged at debug.
        log().setLevel(LogLevel.DEBUG);
    });

    afterEach(() =>
    {
        restoreLogger();
    });

    async function debugLines(): Promise<readonly string[]>
    {
        await flushTestLogger();

        return transport.records().filter((record) => record.levelName === "DEBUG" && record.channel === "HTTP").map((record) => record.message);
    }

    describe("when it applies", () =>
    {
        test("a browser's POST is answered 303 back to the form, with Vary: Accept, and nothing is logged as an error", async () =>
        {
            const sent = await submit(subscribeHarness(), "/subscribe");

            await flushTestLogger();

            expect(sent.response.status).toBe(303);
            expect(sent.response.headers.get("Location")).toBe(`${SessionKernelHarness.APPLICATION_URL}/subscribe`);
            expect(sent.response.headers.get("Vary")).toContain("Accept");
            expect(transport.records().filter((record) => record.levelName === "ERROR" || record.levelName === "WARN")).toEqual([]);
        });

        test.each(["PUT", "PATCH", "DELETE"])("a browser's %s is redirected too", async (method) =>
        {
            expect((await submit(subscribeHarness(), "/subscribe", { method: method })).response.status).toBe(303);
        });

        test("a form's POST handled as a PUT is redirected", async () =>
        {
            expect((await submit(subscribeHarness(), "/subscribe?_method=PUT")).response.status).toBe(303);
        });
    });

    describe("each condition that keeps the 422, with nothing flashed", () =>
    {
        test.each([
            ["a GET", { method: "GET", body: null }, "/subscribe-get"],
            ["a HEAD", { method: "HEAD", body: null }, "/subscribe-get"],
            ["a JSON client", { accept: "application/json" }, "/subscribe"],
            ["a client stating no preference", { accept: "*/*" }, "/subscribe"],
        ] as const)("%s", async (_label, options, path) =>
        {
            const harness = subscribeHarness();

            harness.route("GET", "/subscribe-get", () =>
            {
                throw new ValidationException(FAILURE);
            });

            const sent = await submit(harness, path, options);

            expect(sent.response.status).toBe(422);
            expect(sent.sessionSetCookie).toBeNull();
        });

        test("a route with no session", async () =>
        {
            const sent = await submit(subscribeHarness(), "/no-session");

            expect(sent.response.status).toBe(422);
            expect(sent.sessionSetCookie).toBeNull();
        });

        test("an application's own ValidationException handler still wins", async () =>
        {
            class OwnValidationHandler extends HttpExceptionHandler
            {
                public override async render(_error: unknown, context: Context): Promise<HttpResponse | null>
                {
                    return context.response.text("handled by the app", 400);
                }
            }

            const harness = SessionKernelHarness.create({
                exceptionHandlers: [{ exceptions: [ValidationException], handler: OwnValidationHandler }],
            });

            harness.route("POST", "/subscribe", () =>
            {
                throw new ValidationException(FAILURE);
            });

            const sent = await submit(harness, "/subscribe");

            expect([sent.response.status, await sent.response.text()]).toEqual([400, "handled by the app"]);
        });
    });

    describe("what is flashed", () =>
    {
        test("the round trip: the form posted to its own address comes back with its input and errors, and the next visit shows neither", async () =>
        {
            const harness = subscribeHarness();
            const browser = harness.browser();
            const redirect = await browser.submitForm("/subscribe", { email: "<ada>", name: "Ada" }, { refererPath: "/subscribe" });
            const formShown = await browser.followRedirect(redirect);
            const visitedAgain = await browser.send("/subscribe", { headers: { "Accept": BROWSER_ACCEPT } });

            expect(redirect.response.status).toBe(303);
            expect(await formShown.response.text()).toBe("<form><input name=\"email\" value=\"&lt;ada&gt;\"><input name=\"name\" value=\"Ada\"><input name=\"password\" value=\"\"><input name=\"Password\" value=\"\"><i>0</i><b>The email field is required.</b></form>");
            expect(await visitedAgain.response.text()).toBe("<form><input name=\"email\" value=\"\"><input name=\"name\" value=\"\"><input name=\"password\" value=\"\"><input name=\"Password\" value=\"\"><i>0</i></form>");
        });

        test("a password field, in any case, and an uploaded file are never flashed", async () =>
        {
            const harness = subscribeHarness();
            const browser = harness.browser();
            const body = new FormData();

            body.set("email", "a@b.test");
            body.set("password", "secret-one");
            body.set("Password", "secret-two");
            body.set("avatar", new File(["picture"], "a.png", { type: "image/png" }));

            // One encoding of the form, so its boundary and its body agree.
            const encoded = new Response(body);
            const redirect = await browser.send("/subscribe", {
                method: "POST",
                body: await encoded.clone().text(),
                headers: {
                    "Accept": BROWSER_ACCEPT,
                    "Content-Type": encoded.headers.get("Content-Type") ?? "",
                    "Referer": `${SessionKernelHarness.APPLICATION_URL}/subscribe`,
                },
            });
            const page = await (await browser.followRedirect(redirect)).response.text();

            expect(page).toContain("<input name=\"email\" value=\"a@b.test\">");
            expect(page).not.toContain("secret-one");
            expect(page).not.toContain("secret-two");
            expect(page).not.toContain("picture");
        });

        test("input exactly at the byte budget is flashed, and one byte over is not, while the errors still are", async () =>
        {
            // {"long":"…"} is 11 bytes around the value.
            const atBudget = "x".repeat(BUDGET - 11);
            const overBudget = "x".repeat(BUDGET - 10);

            for (const [value, expectedLength] of [[atBudget, atBudget.length], [overBudget, 0]] as const)
            {
                const harness = subscribeHarness();
                const browser = harness.browser();
                const page = await (await browser.followRedirect(await browser.submitForm("/subscribe", { long: value }, { refererPath: "/subscribe" }))).response.text();

                expect(page).toContain(`<i>${expectedLength}</i>`);
                expect(page).toContain("<b>The email field is required.</b>");
            }

            expect(await debugLines()).toContain(
                "A failed validation was redirected back to its form with its errors but without its input, because the input is larger than the most the redirect flashes."
            );
        });

        test("the budget counts bytes, not characters: input under it in characters but over it in bytes is not flashed", async () =>
        {
            const twoByteCharacters = "é".repeat(Math.ceil(BUDGET / 2));
            const harness = subscribeHarness();
            const browser = harness.browser();

            expect(twoByteCharacters.length).toBeLessThan(BUDGET);

            const page = await (await browser.followRedirect(await browser.submitForm("/subscribe", { long: twoByteCharacters }, { refererPath: "/subscribe" }))).response.text();

            expect(page).toContain("<i>0</i>");
        });
    });

    describe("each way the redirect is reduced, logged at debug", () =>
    {
        test("a body that cannot be read is answered 422, and nothing is flashed: the input is read before the errors are", async () =>
        {
            const sent = await submit(subscribeHarness(), "/subscribe", { body: "{not json", contentType: "application/json" });

            expect(sent.response.status).toBe(422);
            expect(sent.sessionSetCookie).toBeNull();
            expect(await debugLines()).toContain(
                "A failed validation was answered with a 422, not a redirect back to its form, because the request's body could not be read to flash its input."
            );
        });

        test("input the session refuses to hold is left out, and the errors are still flashed", async () =>
        {
            const harness = subscribeHarness();
            const browser = harness.browser();
            // A JSON body can hold a number too large to be finite, which
            // the session refuses to store.
            const redirect = await browser.send("/subscribe", {
                method: "POST",
                body: "{\"email\":\"kept-not\",\"size\":1e400}",
                headers: { "Accept": BROWSER_ACCEPT, "Content-Type": "application/json", "Referer": `${SessionKernelHarness.APPLICATION_URL}/subscribe` },
            });
            const page = await (await browser.followRedirect(redirect)).response.text();

            expect(redirect.response.status).toBe(303);
            expect(page).toContain("<b>The email field is required.</b>");
            expect(page).toContain("<input name=\"email\" value=\"\">");
            expect(await debugLines()).toContain(
                "A failed validation was redirected back to its form with its errors but without its input, because the session refused to hold the input."
            );
        });

        test("input that cannot be measured as JSON is left out, and the form is still redirected back with its errors", async () =>
        {
            const originalStringify = JSON.stringify;
            // Refuses only the submitted input, the one object holding a
            // field named `unmeasurable`, as JSON refuses a value it cannot
            // hold; every other call is written as it would be.
            const stringify = spyOn(JSON, "stringify").mockImplementation((value: unknown, ...otherArguments: unknown[]): string =>
            {
                if (typeof value === "object" && value !== null && Object.hasOwn(value, "unmeasurable"))
                {
                    throw new TypeError("Do not know how to serialize a BigInt");
                }

                const written: string = Reflect.apply(originalStringify, JSON, [value, ...otherArguments]);

                return written;
            });

            let sent: SentRequest;

            try
            {
                sent = await submit(subscribeHarness(), "/subscribe", { body: formBody({ email: "", unmeasurable: "yes" }) });
            }
            finally
            {
                stringify.mockRestore();
            }

            expect(sent.response.status).toBe(303);
            expect(sent.sessionSetCookie).not.toBeNull();
            expect(await debugLines()).toContain(
                "A failed validation was redirected back to its form with its errors but without its input, because the input could not be written as JSON to measure it."
            );
        });

        test("a Context built with no URL generator keeps the 422", async () =>
        {
            const wiring = SessionTestWiring.create();
            const container = createTestServiceContainer();
            const router = new Router();

            container.registerFrameworkSingleton(SessionMiddleware as unknown as ServiceConstructor<SessionMiddleware>, new SessionMiddleware(wiring.lifecycle), "SessionMiddleware");
            router.post("/subscribe", () =>
            {
                throw new ValidationException(FAILURE);
            }).middleware(SessionMiddleware);
            router.compile(container);

            const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, { serviceContainer: container, ...wiring.kernelOptions() });
            const context = wiring.context(wiring.request("/subscribe", { method: "POST", body: formBody({ email: "" }), headers: { "Accept": BROWSER_ACCEPT, "Content-Type": "application/x-www-form-urlencoded" } }), { abortBroker: RequestAbortBroker.standalone() });
            const response = await kernel.handle(context);

            expect(response.status).toBe(422);
            expect(await debugLines()).toContain(
                "A failed validation was answered with a 422, not a redirect back to its form, because the request's Context was built with no UrlGenerator to build the redirect with."
            );
        });
    });
    describe("the same redirect for a form refused for its CSRF token", () =>
    {
        /** Sends `body` to the refusing `POST /subscribe` as the form does, from a visitor whose session is stored. */
        async function submitWithStoredSession(harness: SessionKernelHarness, body: string, contentType: string = "application/x-www-form-urlencoded"): Promise<SentRequest>
        {
            const seeded = await harness.wiring.withSession();

            return await harness.send("/subscribe", {
                method: "POST",
                body: body,
                cookieHeader: seeded.cookieHeader,
                headers: { "Accept": BROWSER_ACCEPT, "Content-Type": contentType, "Referer": `${SessionKernelHarness.APPLICATION_URL}/subscribe` },
            });
        }

        test("a body that cannot be read keeps the 403, flashes nothing, and is recorded in the CSRF refusal's own words", async () =>
        {
            const sent = await submitWithStoredSession(staleFormHarness(), "{not json", "application/json");

            expect(sent.response.status).toBe(403);
            expect(await debugLines()).toContain(
                "A form refused for its CSRF token was answered with a 403, not a redirect back to its form, because the request's body could not be read to flash its input."
            );
        });

        test("input over the byte budget is left out, the form is still sent back, and the record is in the CSRF refusal's own words", async () =>
        {
            const harness = staleFormHarness();
            const sent = await submitWithStoredSession(harness, formBody({ long: "x".repeat(BUDGET) }));

            expect(sent.response.status).toBe(303);
            expect(await debugLines()).toContain(
                "A form refused for its CSRF token was redirected back to its form with its errors but without its input, because the input is larger than the most the redirect flashes."
            );
        });

        test("input the session refuses to hold is left out, the form is still sent back, and the record is in the CSRF refusal's own words", async () =>
        {
            const sent = await submitWithStoredSession(staleFormHarness(), "{\"email\":\"kept-not\",\"size\":1e400}", "application/json");

            expect(sent.response.status).toBe(303);
            expect(await debugLines()).toContain(
                "A form refused for its CSRF token was redirected back to its form with its errors but without its input, because the session refused to hold the input."
            );
        });

        test("from a visitor with no stored session the input is never read, so a body that cannot be read is still sent back, and no reduced redirect is recorded", async () =>
        {
            const sent = await submit(staleFormHarness(), "/subscribe", { body: "{not json", contentType: "application/json" });

            expect(sent.response.status).toBe(303);
            expect((await debugLines()).filter((line) => line.startsWith("A form refused for its CSRF token"))).toEqual([]);
        });

        test("a Context built with no URL generator keeps the 403, recorded in the CSRF refusal's own words", async () =>
        {
            const wiring = SessionTestWiring.create();
            const container = createTestServiceContainer();
            const router = new Router();

            container.registerFrameworkSingleton(SessionMiddleware as unknown as ServiceConstructor<SessionMiddleware>, new SessionMiddleware(wiring.lifecycle), "SessionMiddleware");
            router.post("/subscribe", () =>
            {
                throw new CsrfTokenMismatchException({
                    isFromOwnPage: true,
                    hasSubmittedToken: false,
                    comparedOrigins: { secFetchSite: "same-origin", originHeader: null, applicationOrigin: SessionKernelHarness.APPLICATION_URL },
                });
            }).middleware(SessionMiddleware);
            router.compile(container);

            const kernel = createTestHttpKernel(router, new MiddlewareGlobalRegistry(), null, { serviceContainer: container, ...wiring.kernelOptions() });
            const context = wiring.context(wiring.request("/subscribe", { method: "POST", body: formBody({ email: "" }), headers: { "Accept": BROWSER_ACCEPT, "Content-Type": "application/x-www-form-urlencoded" } }), { abortBroker: RequestAbortBroker.standalone() });
            const response = await kernel.handle(context);

            expect(response.status).toBe(403);
            expect(await debugLines()).toContain(
                "A form refused for its CSRF token was answered with a 403, not a redirect back to its form, because the request's Context was built with no UrlGenerator to build the redirect with."
            );
        });
    });
});
