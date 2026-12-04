import { afterEach, describe, expect, test } from "bun:test";

import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import type { RequestAuthBinding } from "@voltis/modules/Http/Auth/Contracts/RequestAuthBinding";
import { ErrorViewMap } from "@voltis/modules/Http/ExceptionHandling/ErrorViewMap";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { RouteContext } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { UrlGenerator } from "@voltis/modules/Http/Url/UrlGenerator";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { PublicFileIndex } from "@voltis/modules/Http/PublicFiles/PublicFileIndex";
import { SessionSchema } from "@voltis/modules/Session/SessionSchema";
import { PublicFolderBuilder } from "@voltis/modules/Testing/Internal/FileSystem/PublicFolderBuilder";
import { SessionKernelHarness } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import { SessionTestWiring } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";
import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";
import { html } from "@voltis/modules/View/Helpers/html";
import { ViewRenderer } from "@voltis/modules/View/Rendering/ViewRenderer";
import { HtmlSanitiser } from "@voltis/modules/View/Sanitisation/HtmlSanitiser";
import type { Template } from "@voltis/modules/View/Template";
import { View } from "@voltis/modules/View/View";

/**
 * `SessionKernelHarness` runs requests through a real HTTP kernel with
 * sessions wired over the in-memory store, for the session's
 * integration tests. These cases pin what those tests rely on: a session
 * route really starts and saves a session, the browser it hands out
 * sends that session's cookie back, and a route registered without the
 * session middleware has no session. `SessionBrowser.test.ts` covers the
 * browser itself.
 */

const VisitSession = SessionSchema.define("visit", { count: SessionSchema.value<number>() });

class StyledPageView extends View
{
    public render(): Template
    {
        return html`<style>p { margin: 0; }</style><p>page</p>`;
    }
}

class MissingPageView extends View
{
    public render(): Template
    {
        return html`<p>The harness's missing page.</p>`;
    }
}

const BROWSER_ACCEPT = "text/html,application/xhtml+xml";

describe("SessionKernelHarness", () =>
{
    SessionTestWiring.installIsolation();

    test("a session route stores a session on its first write, and the browser sends its cookie back", async () =>
    {
        const harness = SessionKernelHarness.create();

        harness.route("POST", "/count", (context) =>
        {
            context.session.put(VisitSession.count, (context.session.get(VisitSession.count) ?? 0) + 1);

            return context.response.json({ count: context.session.get(VisitSession.count) });
        });

        const browser = harness.browser();
        const first = await browser.send("/count", { method: "POST" });
        const second = await browser.send("/count", { method: "POST" });

        expect(first.sessionSetCookie).not.toBeNull();
        expect(await second.response.json()).toEqual({ count: 2 });
        expect(second.sessionSetCookie).toBeNull();
        expect(harness.wiring.driver.storedRecords()).toHaveLength(1);
    });

    test("a route registered without the session middleware has no session", async () =>
    {
        const harness = SessionKernelHarness.create();

        harness.plainRoute("GET", "/plain", (context) => context.response.json({ id: context.session.id }));

        const sent = await harness.send("/plain", { headers: { Accept: "application/json" } });

        expect(sent.response.status).toBe(500);
    });

    test("a locked route takes and gives back the session's lease", async () =>
    {
        const harness = SessionKernelHarness.create();
        const seeded = await harness.wiring.withSession({ values: { "visit.count": 1 } });

        harness.route("POST", "/locked", (context) => context.response.json({ count: context.session.get(VisitSession.count) }), { locked: true });

        const sent = await harness.send("/locked", { method: "POST", cookieHeader: seeded.cookieHeader });

        expect(await sent.response.json()).toEqual({ count: 1 });
        expect(harness.wiring.driver.callsOf("acquireLock")).toBe(1);
        expect(harness.wiring.driver.storedLease(seeded.record.id)?.lockOwner).toBeNull();
    });

    test("each request's context builds URLs against the application URL, so context.redirect works on its routes", async () =>
    {
        const harness = SessionKernelHarness.create();

        harness.route("POST", "/done", (context) => context.redirect.to("/thanks"));

        const sent = await harness.send("/done", { method: "POST" });

        expect([sent.response.status, sent.response.headers.get("Location")]).toEqual([302, `${SessionKernelHarness.APPLICATION_URL}/thanks`]);
    });

    test("a request addressed to another origin reaches its route with that host, while the URL generator stays on the application URL", async () =>
    {
        const harness = SessionKernelHarness.create();

        harness.route("POST", "/done", (context) => context.redirect.to("/thanks"));

        const sent = await harness.send("/done", { method: "POST", origin: "http://evil.test", headers: { Host: "evil.test" } });

        expect(sent.context.request.url.host).toBe("evil.test");
        expect(sent.response.headers.get("Location")).toBe(`${SessionKernelHarness.APPLICATION_URL}/thanks`);
    });

    describe("what the views and forms suites give it", () =>
    {
        afterEach(() =>
        {
            PublicFolderBuilder.removeAll();
        });

        test("a route answers with a view through the renderer given, its tags carrying the request's nonce when the policy uses one", async () =>
        {
            const harness = SessionKernelHarness.create({
                viewRenderer: new ViewRenderer(new HtmlSanitiser()),
                contentSecurityPolicyUsesNonce: true,
            });

            harness.plainRoute("GET", "/page", (context) => context.response.view(StyledPageView));

            const sent = await harness.send("/page");

            expect(await sent.response.text()).toBe(`<style nonce="${sent.context.cspNonce}">p { margin: 0; }</style><p>page</p>`);
        });

        test("an error view the harness is given renders for a page request no route answers", async () =>
        {
            const harness = SessionKernelHarness.create({
                viewRenderer: new ViewRenderer(new HtmlSanitiser()),
                errorViews: ErrorViewMap.empty().with({ 404: MissingPageView }),
            });

            const sent = await harness.send("/nowhere", { headers: { "Accept": BROWSER_ACCEPT } });

            expect(sent.response.status).toBe(404);
            expect(await sent.response.text()).toBe("<p>The harness's missing page.</p>");
        });

        test("a public file index the harness is given is answered ahead of the routes", async () =>
        {
            const folder = PublicFolderBuilder.create().file("robots.txt", "User-agent: *");
            const publicFileIndex = new PublicFileIndex({ publicFolderPath: folder.publicFolder, refreshesOnMiss: false });

            publicFileIndex.build();

            const harness = SessionKernelHarness.create({ publicFileIndex: publicFileIndex });
            const sent = await harness.send("/robots.txt");

            expect(await sent.response.text()).toBe("User-agent: *");
        });

        test("the method-spoofing setting reaches each request, so a form's POST names the method its request is handled as", async () =>
        {
            const spoofing = SessionKernelHarness.create({ allowMethodSpoofing: true });
            const plain = SessionKernelHarness.create();

            for (const harness of [spoofing, plain])
            {
                harness.plainRoute("PUT", "/event", (context) => context.response.json({ method: context.request.method }));
            }

            const spoofed = await spoofing.send("/event?_method=PUT", { method: "POST" });
            const refused = await plain.send("/event?_method=PUT", { method: "POST" });

            expect(await spoofed.response.json()).toEqual({ method: "PUT" });
            expect(refused.response.status).toBe(405);
        });

        test("the kernel is given the URL generator over its routes, so a browser's failed form is redirected back to the page it came from", async () =>
        {
            const harness = SessionKernelHarness.create();

            harness.route("POST", "/subscribe", () =>
            {
                throw new ValidationException({ email: ["The email field is required."] });
            });

            const sent = await harness.send("/subscribe", {
                method: "POST",
                headers: { "Accept": BROWSER_ACCEPT, "Referer": `${SessionKernelHarness.APPLICATION_URL}/subscribe` },
            });

            expect(sent.response.status).toBe(303);
            expect(sent.response.headers.get("Location")).toBe(`${SessionKernelHarness.APPLICATION_URL}/subscribe`);
        });
    });
});

describe("SessionKernelHarness — over a suite's own container, wiring and auth binding", () =>
{
    SessionTestWiring.installIsolation();

    test("given a container, it resolves routes' middleware from it and registers its URL generator there, as the Http module does", async () =>
    {
        const container = createTestServiceContainer();
        const harness = SessionKernelHarness.create({ container: container });

        harness.route("GET", "/ping", (context) => context.response.json({ ok: true }));

        expect(harness.container).toBe(container);
        expect((await harness.send("/ping")).response.status).toBe(200);
        expect(container.has(UrlGenerator as unknown as ServiceConstructor<UrlGenerator>)).toBe(true);
        expect((await container.resolve(UrlGenerator as unknown as ServiceConstructor<UrlGenerator>)).to("/account", {}, { absolute: true }))
            .toBe(`${SessionKernelHarness.APPLICATION_URL}/account`);
    });

    test("given a wiring, it runs its requests through that wiring's sessions, and refuses the wiring's own options beside it", async () =>
    {
        const wiring = SessionTestWiring.create();
        const harness = SessionKernelHarness.create({ wiring: wiring });

        harness.route("POST", "/count", (context) =>
        {
            context.session.put(VisitSession.count, 1);

            return context.response.noContent();
        });
        await harness.send("/count", { method: "POST" });

        expect(harness.wiring).toBe(wiring);
        expect(wiring.driver.storedRecords()).toHaveLength(1);
        expect(() => SessionKernelHarness.create({ wiring: wiring, isProduction: true }))
            .toThrow("SessionKernelHarness was given a session wiring and options of the wiring's own beside it");
    });

    test("given an auth binding, every request's context reads its user through it, and without one a context has none", async () =>
    {
        const askedFor: string[] = [];
        const authBinding: RequestAuthBinding = {
            authFor: () =>
            {
                throw new Error("not read in this case");
            },
            userFor: (context) =>
            {
                askedFor.push(context.request.path);

                return null;
            },
            hasAuth: () => true,
            checkBeforeServing: () => undefined,
        };
        const bound = SessionKernelHarness.create({ authBinding: authBinding });
        const unbound = SessionKernelHarness.create();
        const readUser = (context: RouteContext): HttpResponse => context.response.json({ user: context.user });

        bound.route("GET", "/who", readUser);
        unbound.route("GET", "/who", readUser);

        expect((await bound.send("/who")).response.status).toBe(200);
        expect(askedFor).toEqual(["/who"]);
        expect((await unbound.send("/who")).response.status).toBe(500);
    });
});
