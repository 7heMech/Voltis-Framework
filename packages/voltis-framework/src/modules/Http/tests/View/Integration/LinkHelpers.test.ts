import { beforeAll, describe, expect, test } from "bun:test";

import { ErrorViewMap } from "@voltis/modules/Http/ExceptionHandling/ErrorViewMap";
import type { ErrorViewProps } from "@voltis/modules/Http/ExceptionHandling/Types/ErrorViewProps";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { RouteUrlMaterialiser } from "@voltis/modules/Http/Routing/RouteUrlMaterialiser";
import { InvalidApplicationUrlError } from "@voltis/modules/Http/Url/InvalidApplicationUrlError";
import { UrlGenerator } from "@voltis/modules/Http/Url/UrlGenerator";
import { UrlSigner } from "@voltis/modules/Http/Url/UrlSigner";
import { HttpViewRenderContext } from "@voltis/modules/Http/View/HttpViewRenderContext";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { makeEncryptionManager } from "@voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";
import { testContext } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { SessionBrowser } from "@voltis/modules/Testing/Internal/Session/SessionBrowser";
import { SessionKernelHarness } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import type { SessionRequestOptions } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import { SessionTestWiring } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";
import { ScriptedViewRenderContext } from "@voltis/modules/Testing/Internal/View/ScriptedViewRenderContext";
import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";
import { html } from "@voltis/modules/View/Helpers/html";
import { ViewRenderer } from "@voltis/modules/View/Rendering/ViewRenderer";
import { HtmlSanitiser } from "@voltis/modules/View/Sanitisation/HtmlSanitiser";
import type { Template } from "@voltis/modules/View/Template";
import { View } from "@voltis/modules/View/View";

/**
 * A view's `route()` and `url()`, built by the URL generator the server
 * gives each request. They write paths by default, under the path
 * `app.url` holds, so a page's links work at whatever address the
 * browser reached the application at, and a full URL on `app.url` when
 * asked for one. Nothing a client sends, its `Host` or
 * `X-Forwarded-Host` among it, changes a link, a redirect back, or which
 * pages a redirect back follows: every one of them reads `app.url`.
 */
const APPLICATION_URL = SessionKernelHarness.APPLICATION_URL;

/** What a client that names another host sends with each request. */
const HOSTILE_HOST_REQUEST: SessionRequestOptions = {
    origin: "http://evil.test",
    headers: {
        "Host": "evil.test",
        "X-Forwarded-Host": "evil.test",
        "X-Forwarded-Proto": "https",
    },
};

class LinksView extends View
{
    public render(): Template
    {
        return html`
            <nav>
                <a href="${ this.route("users.show", { id: 7, tab: "a b" }) }">User</a>
                <a href="${ this.url("/search", { q: 1 }) }">Search</a>
                <a href="${ this.route("users.show", { id: 7 }, { absolute: true }) }">User, in full</a>
                <a href="${ this.url("/help", undefined, { absolute: true }) }">Help, in full</a>
            </nav>
        `;
    }
}

class PathLinksView extends View
{
    public render(): Template
    {
        return html`<a href="${ this.route("users.show", { id: 7 }) }">User</a><a href="${ this.url("/search") }">Search</a>`;
    }
}

class FullLinkView extends View
{
    public render(): Template
    {
        return html`<link rel="canonical" href="${ this.url("/help", undefined, { absolute: true }) }">`;
    }
}

class HostileLinkView extends View
{
    public render(): Template
    {
        return html`<a href="${ this.url("//evil.test/x") }">One</a><a href="${ this.url("/\\evil.test/x") }">Two</a>`;
    }
}

class EveryOptionView extends View
{
    public render(): Template
    {
        return html`
            <a href="${ this.route("users.show", { id: 1 }) }">One</a>
            <a href="${ this.route("users.show", { id: 2 }, {}) }">Two</a>
            <a href="${ this.route("users.show", { id: 3 }, { absolute: true }) }">Three</a>
            <a href="${ this.url("/a") }">Four</a>
            <a href="${ this.url("/b", undefined, { absolute: false }) }">Five</a>
            <a href="${ this.url("/c", undefined, { absolute: true }) }">Six</a>
        `;
    }
}

class MissingPageLinksView extends View<ErrorViewProps>
{
    public render(): Template
    {
        return html`<p>${ this.props.message }</p><a href="${ this.route("home") }">Home</a><link rel="canonical" href="${ this.url("/help", undefined, { absolute: true }) }">`;
    }
}

/** A URL generator over a router with a home page and users.show, building on `applicationUrl` as `app.url`. */
function generatorFor(applicationUrl: string): UrlGenerator
{
    const router = new Router();
    const inertHandler = (): HttpResponse =>
    {
        throw new Error("No route of the link suite is run.");
    };

    router.get("/", inertHandler).name("home");
    router.get("/users/:id", inertHandler).name("users.show");
    router.compile(createTestServiceContainer());

    return new UrlGenerator(
        router.namedRouteRegistry(),
        router.controllerActionRouteIndex(),
        new RouteUrlMaterialiser(),
        new UrlSigner(makeEncryptionManager()),
        () => applicationUrl
    );
}

/** The hrefs of `view` rendered for a request, as Http renders a response's view, with links built on `applicationUrl`. */
function hrefsUnder(applicationUrl: string, view: View<object>): readonly string[]
{
    const renderContext = new HttpViewRenderContext(testContext(new Request("http://app.test/page")), generatorFor(applicationUrl), null);
    const rendered = new ViewRenderer(new HtmlSanitiser()).renderWithContext(view, renderContext);

    return [...rendered.matchAll(/href="([^"]*)"/g)].map((match) => match[1] ?? "");
}

/** A harness whose /page renders LinksView and whose named routes are the ones the views link to. */
function linksHarness(): SessionKernelHarness
{
    const harness = SessionKernelHarness.create({
        viewRenderer: new ViewRenderer(new HtmlSanitiser()),
        errorViews: ErrorViewMap.empty().with({ 404: MissingPageLinksView }),
    });

    harness.plainRoute("GET", "/", (context) => context.response.text("home")).name("home");
    harness.plainRoute("GET", "/users/:id", (context) => context.response.text("user")).name("users.show");
    harness.plainRoute("GET", "/page", (context) => context.response.view(LinksView));
    harness.plainRoute("POST", "/save", (context) => context.redirect.back({ fallback: "/cart" }));
    harness.route("POST", "/subscribe", () =>
    {
        throw new ValidationException({ email: ["The email field is required."] });
    });

    return harness;
}

describe("a view's link helpers", () =>
{
    beforeAll(() =>
    {
        ensureTestLoggerBootstrapped();
    });

    describe("through the URL generator a request's view is rendered with", () =>
    {
        test("with app.url at the root of its address, links are paths, and a full URL is given only when asked for", () =>
        {
            expect(hrefsUnder("https://app.test", new LinksView())).toEqual([
                "/users/7?tab=a%20b",
                "/search?q=1",
                "https://app.test/users/7",
                "https://app.test/help",
            ]);
        });

        test.each([
            ["below a path", "https://app.test/shop"],
            ["below a path with a closing slash, which is not doubled", "https://app.test/shop/"],
        ])("with app.url %s, every link is under that path", (_, applicationUrl) =>
        {
            expect(hrefsUnder(applicationUrl, new LinksView())).toEqual([
                "/shop/users/7?tab=a%20b",
                "/shop/search?q=1",
                "https://app.test/shop/users/7",
                "https://app.test/shop/help",
            ]);
        });

        test("with app.url below a nested path, links are under the whole path", () =>
        {
            expect(hrefsUnder("https://app.test/eu/shop", new PathLinksView())).toEqual(["/eu/shop/users/7", "/eu/shop/search"]);
        });

        test("with the empty opt-out, links are the bare paths", () =>
        {
            expect(hrefsUnder("", new PathLinksView())).toEqual(["/users/7", "/search"]);
        });

        test("with the empty opt-out, a full URL asked for is refused, since there is no address to build it on", () =>
        {
            expect(() => hrefsUnder("", new FullLinkView())).toThrow(InvalidApplicationUrlError);
            expect(() => hrefsUnder("", new FullLinkView())).toThrow("'app.url' is empty (the opt-out value)");
            expect(() => hrefsUnder("", new FullLinkView())).toThrow("A link in a mail is always a full URL, so an app that sends mail with links needs 'app.url' set.");
        });

        test("a path a browser would read as another host is made a path of this application, at the root and below a path", () =>
        {
            expect(hrefsUnder("https://app.test", new HostileLinkView())).toEqual(["/evil.test/x", "/evil.test/x"]);
            expect(hrefsUnder("https://app.test/shop", new HostileLinkView())).toEqual(["/shop/evil.test/x", "/shop/evil.test/x"]);
        });

        test.each([
            ["two slashes", "https://app.test//evil.test"],
            ["a backslash, which the URL parser reads as a slash", "https://app.test/\\evil.test"],
            ["three slashes", "https://app.test///evil.test/"],
        ])("an app.url whose path starts with %s cannot make a link protocol-relative", (_, applicationUrl) =>
        {
            expect(hrefsUnder(applicationUrl, new PathLinksView())).toEqual(["/evil.test/users/7", "/evil.test/search"]);
        });
    });

    describe("what the helpers ask the URL builder for", () =>
    {
        test("absolute is always set: false unless the view asked for a full URL with absolute: true", () =>
        {
            const renderContext = new ScriptedViewRenderContext({ links: generatorFor("https://app.test") });

            new ViewRenderer(new HtmlSanitiser()).renderWithContext(new EveryOptionView(), renderContext);

            const asked = renderContext.calls.flatMap((call) => (call.method === "route" || call.method === "to") ? [[call.method, call.absolute]] : []);

            expect(asked).toEqual([
                ["route", false],
                ["route", false],
                ["route", true],
                ["to", false],
                ["to", false],
                ["to", true],
            ]);
        });
    });

    describe("through the kernel", () =>
    {
        SessionTestWiring.installIsolation();

        test("an error view's route() and url() build the same links a page's do", async () =>
        {
            const sent = await linksHarness().send("/nowhere", { headers: { "Accept": SessionBrowser.BROWSER_PAGE_ACCEPT } });

            expect(sent.response.status).toBe(404);
            expect(await sent.response.text()).toBe(`<p>Not Found</p><a href="/">Home</a><link rel="canonical" href="${APPLICATION_URL}/help">`);
        });
    });

    describe("the Host header is never trusted", () =>
    {
        SessionTestWiring.installIsolation();

        test("a page's links are the same whatever host the client names", async () =>
        {
            const harness = linksHarness();
            const plain = await (await harness.send("/page")).response.text();
            const hostile = await (await harness.send("/page", HOSTILE_HOST_REQUEST)).response.text();

            expect(hostile).toBe(plain);
            expect(hostile).toContain(`href="${APPLICATION_URL}/users/7"`);
            expect(hostile).not.toContain("evil.test");
        });

        test("an error view's links are the same whatever host the client names", async () =>
        {
            const harness = linksHarness();
            const pageRequest = { headers: { "Accept": SessionBrowser.BROWSER_PAGE_ACCEPT } };
            const plain = await (await harness.send("/nowhere", pageRequest)).response.text();
            const hostile = await (await harness.send("/nowhere", {
                ...HOSTILE_HOST_REQUEST,
                headers: { ...HOSTILE_HOST_REQUEST.headers, ...pageRequest.headers },
            })).response.text();

            expect(hostile).toBe(plain);
            expect(hostile).not.toContain("evil.test");
        });

        test("a redirect back to one of the application's pages goes to app.url, not to the host the client named", async () =>
        {
            const sent = await linksHarness().send("/save", {
                ...HOSTILE_HOST_REQUEST,
                method: "POST",
                headers: { ...HOSTILE_HOST_REQUEST.headers, "Referer": `${APPLICATION_URL}/account` },
            });

            expect(sent.response.headers.get("Location")).toBe(`${APPLICATION_URL}/account`);
        });

        test("a Referer on the host the client named is not taken for one of the application's pages: the visitor goes to the fallback", async () =>
        {
            const sent = await linksHarness().send("/save", {
                ...HOSTILE_HOST_REQUEST,
                method: "POST",
                headers: { ...HOSTILE_HOST_REQUEST.headers, "Referer": "http://evil.test/account" },
            });

            expect(sent.response.headers.get("Location")).toBe(`${APPLICATION_URL}/cart`);
        });

        test("the redirect back to a form that failed validation goes to app.url", async () =>
        {
            const sent = await linksHarness().send("/subscribe", {
                ...HOSTILE_HOST_REQUEST,
                method: "POST",
                body: "email=",
                headers: {
                    ...HOSTILE_HOST_REQUEST.headers,
                    "Accept": SessionBrowser.BROWSER_PAGE_ACCEPT,
                    "Content-Type": "application/x-www-form-urlencoded",
                    "Referer": `${APPLICATION_URL}/subscribe`,
                },
            });

            expect(sent.response.status).toBe(303);
            expect(sent.response.headers.get("Location")).toBe(`${APPLICATION_URL}/subscribe`);
        });
    });
});
