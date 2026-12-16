import { describe, expect, test } from "bun:test";

import { CsrfTokenMask } from "#voltis/modules/Session/Csrf/CsrfTokenMask";
import { SessionNotStartedError } from "#voltis/modules/Session/Errors/SessionNotStartedError";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { testContext } from "#voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { SessionKernelHarness } from "#voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import { SessionTestWiring } from "#voltis/modules/Testing/Internal/Session/SessionTestWiring";
import { html } from "#voltis/modules/View/Helpers/html";
import { ViewRenderer } from "#voltis/modules/View/Rendering/ViewRenderer";
import { HtmlSanitiser } from "#voltis/modules/View/Sanitisation/HtmlSanitiser";
import type { Template } from "#voltis/modules/View/Template";
import { View } from "#voltis/modules/View/View";

/**
 * The form helpers read the request's session at the moment a view
 * calls them, and only then: a page that calls none leaves its response
 * shareable by a cache and stores no session, and a page that calls one
 * is private to its visitor. They read through `context.session`, so a
 * route with no session fails as `context.session` fails.
 */
class PlainPageView extends View
{
    public render(): Template
    {
        return html`<p>No form here.</p>`;
    }
}

class TokenView extends View
{
    public render(): Template
    {
        return html`${ this.csrfMetaTag() }${ this.csrfInputField() }`;
    }
}

class FormView extends View<{ readonly field: string }>
{
    public render(): Template
    {
        return html`<input name="${ this.props.field }" value="${ this.old(this.props.field) }"><ul>${ this.errors(this.props.field).map((message) => html`<li>${ message }</li>`) }</ul>`;
    }
}

function harnessWithViews(): SessionKernelHarness
{
    return SessionKernelHarness.create({ viewRenderer: new ViewRenderer(new HtmlSanitiser()) });
}

describe("the form helpers through a request's session", () =>
{
    SessionTestWiring.installIsolation();

    test("a page that calls no helper, on a route with a session, stays shareable: no Vary: Cookie, no no-store, no session cookie", async () =>
    {
        const harness = harnessWithViews();

        harness.route("GET", "/plain", (context) => context.response.view(PlainPageView));

        const sent = await harness.send("/plain");

        expect(sent.response.headers.get("Vary") ?? "").not.toContain("Cookie");
        expect(sent.response.headers.get("Cache-Control") ?? "").not.toContain("no-store");
        expect(sent.sessionSetCookie).toBeNull();
    });

    test("one helper call makes the response private to its visitor, and the session holding the token is stored", async () =>
    {
        const harness = harnessWithViews();

        harness.route("GET", "/form", (context) => context.response.view(TokenView));

        const sent = await harness.send("/form");

        expect(sent.response.headers.get("Vary")).toContain("Cookie");
        expect(sent.response.headers.get("Cache-Control")).toContain("private");
        expect(sent.sessionSetCookie).not.toBeNull();
    });

    test("csrfMetaTag() and csrfInputField() carry the session's one token, each in a disguise of its own, under the names csrf-token and _token", async () =>
    {
        const harness = harnessWithViews();

        harness.route("GET", "/form", (context) => context.response.view(TokenView));

        const page = await (await harness.send("/form")).response.text();
        const metaToken = /<meta name="csrf-token" content="([^"]+)">/u.exec(page)?.[1] ?? "";
        const fieldToken = /<input type="hidden" name="_token" value="([^"]+)">/u.exec(page)?.[1] ?? "";
        const storedToken = SessionTestWiring.csrfTokenStoredIn(harness.wiring.driver.storedRecords()[0] ?? { values: {} });

        // The same text twice in one page is what a disguise exists to avoid.
        expect(fieldToken).not.toBe(metaToken);
        expect(storedToken).not.toBeNull();
        expect([CsrfTokenMask.reveal(metaToken), CsrfTokenMask.reveal(fieldToken)]).toEqual([storedToken, storedToken]);
    });

    test("old() and errors() read what the redirect before flashed: the field's input, and its messages in order", async () =>
    {
        const harness = harnessWithViews();

        harness.route("POST", "/submit", (context) => context.redirect
            .withInput({ title: "<Tea>", constructor: "ignored" })
            .withErrors({ title: ["Too short.", "Must not hold <b>."] })
            .to("/form", 303));
        harness.route("GET", "/form", (context) => context.response.view(FormView, { field: String(context.request.query.get("field") ?? "title") }));

        const browser = harness.browser();
        const page = await browser.followRedirect(await browser.send("/submit", { method: "POST" }));

        expect(await page.response.text()).toBe("<input name=\"title\" value=\"&lt;Tea&gt;\"><ul><li>Too short.</li><li>Must not hold &lt;b&gt;.</li></ul>");
    });

    test("errors() gives nothing for a field with none, and nothing for constructor", async () =>
    {
        const harness = harnessWithViews();

        harness.route("GET", "/form", (context) => context.response.view(FormView, { field: String(context.request.query.get("field")) }));

        expect(await (await harness.send("/form?field=other")).response.text()).toBe("<input name=\"other\" value=\"\"><ul></ul>");
        expect(await (await harness.send("/form?field=constructor")).response.text()).toBe("<input name=\"constructor\" value=\"\"><ul></ul>");
    });

    test("on a route with no session middleware, a helper fails as context.session fails", async () =>
    {
        const harness = harnessWithViews();
        const failures: unknown[] = [];

        harness.plainRoute("GET", "/no-session", (context) =>
        {
            failures.push(FailureCapture.thrown(() => context.response.view(TokenView)));

            return context.response.text("handled");
        });

        await harness.send("/no-session");

        expect(failures[0]).toBeInstanceOf(SessionNotStartedError);
        expect((failures[0] as SessionNotStartedError).reason).toBe("no-session-middleware");
    });
});

describe("context.hasSession()", () =>
{
    SessionTestWiring.installIsolation();

    test("false with no session binding at all", () =>
    {
        expect(testContext(new Request("http://app.test/")).hasSession()).toBe(false);
    });

    test("false on a route with no session middleware, and false when sessions are turned off", async () =>
    {
        const enabled = SessionKernelHarness.create();
        const disabled = SessionKernelHarness.create({ session: { enabled: false } });
        const seen: boolean[] = [];

        enabled.plainRoute("GET", "/x", (context) =>
        {
            seen.push(context.hasSession());

            return context.response.text("x");
        });
        disabled.route("GET", "/x", (context) =>
        {
            seen.push(context.hasSession());

            return context.response.text("x");
        });

        await enabled.send("/x");
        await disabled.send("/x");

        expect(seen).toEqual([false, false]);
    });

    test("true once the session middleware has run, and asking never marks the response private", async () =>
    {
        const harness = SessionKernelHarness.create();
        const seen: boolean[] = [];

        harness.route("GET", "/x", (context) =>
        {
            seen.push(context.hasSession());

            return context.response.text("x");
        });

        const sent = await harness.send("/x");

        expect(seen).toEqual([true]);
        expect(sent.response.headers.get("Vary") ?? "").not.toContain("Cookie");
        expect(sent.sessionSetCookie).toBeNull();
    });
});
