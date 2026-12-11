import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

import type { Context } from "#voltis/modules/Http/Context";
import { InvalidErrorViewMappingError } from "#voltis/modules/Http/ExceptionHandling/Errors/InvalidErrorViewMappingError";
import { ErrorViewMap } from "#voltis/modules/Http/ExceptionHandling/ErrorViewMap";
import type { ErrorViewDefinitions } from "#voltis/modules/Http/ExceptionHandling/Types/ErrorViewDefinitions";
import type { ErrorViewProps } from "#voltis/modules/Http/ExceptionHandling/Types/ErrorViewProps";
import { NotFoundException } from "#voltis/modules/Http/Exceptions/NotFoundException";
import { HttpKernelDefinition } from "#voltis/modules/Http/HttpKernelDefinition";
import { MiddlewareGlobalRegistry } from "#voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { RequestIdPolicy } from "#voltis/modules/Http/RequestId/RequestIdPolicy";
import { Router } from "#voltis/modules/Http/Routing/Router";
import { SecurityHeaderStamper } from "#voltis/modules/Http/SecurityHeaders/SecurityHeaderStamper";
import { SecurityHeadersConfigurationNormaliser } from "#voltis/modules/Http/SecurityHeaders/SecurityHeadersConfigurationNormaliser";
import { Application } from "#voltis/modules/System/Application";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { createTestHttpKernel } from "#voltis/modules/Testing/Internal/Http/HttpKernelTestHelpers";
import { testContext } from "#voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { errorsCapturedBy, installCapturingLogger } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { SessionKernelHarness } from "#voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import { SessionTestWiring } from "#voltis/modules/Testing/Internal/Session/SessionTestWiring";
import { html } from "#voltis/modules/View/Helpers/html";
import { ViewRenderer } from "#voltis/modules/View/Rendering/ViewRenderer";
import { HtmlSanitiser } from "#voltis/modules/View/Sanitisation/HtmlSanitiser";
import type { Template } from "#voltis/modules/View/Template";
import { View } from "#voltis/modules/View/View";

/**
 * An error page is the view the application mapped to the status, else
 * the built-in page. Through the kernel: the unmatched `404` and the
 * `405` use the views; a JSON client still gets the JSON envelope; an
 * error view has no session to read, whatever the request had; the
 * built-in page's style carries the request's nonce when the policy
 * uses one; the request's id reaches the view only while error responses
 * show it; and when even the built-in page fails, the client still gets
 * the minimal JSON `500`.
 */

const BROWSER_ACCEPT = "text/html,application/xhtml+xml";
const NONCE_POLICY = "default-src 'self'; style-src 'nonce-{csp-nonce}'";

class StatusErrorView extends View<ErrorViewProps>
{
    public static readonly displayName: string = "StatusErrorView";

    public render(): Template
    {
        return html`<main data-view="status">${ this.props.status } ${ this.props.message } id=${ this.props.requestId ?? "none" }</main>`;
    }
}

class SessionReadingErrorView extends View<ErrorViewProps>
{
    public static readonly displayName: string = "SessionReadingErrorView";

    public render(): Template
    {
        return html`<input name="email" value="${ this.old("email") }">`;
    }
}

function viewRenderer(): ViewRenderer
{
    return new ViewRenderer(new HtmlSanitiser());
}

function errorViews(definitions: Readonly<Record<string, unknown>>): ErrorViewMap
{
    return ErrorViewMap.empty().with(definitions as ErrorViewDefinitions);
}

describe("error views through the kernel", () =>
{
    SessionTestWiring.installIsolation();

    let transport: CapturingTransport;
    let restoreLogger: () => void;

    beforeEach(() =>
    {
        ({ transport, restore: restoreLogger } = installCapturingLogger());
    });

    afterEach(() =>
    {
        restoreLogger();
    });

    test("the unmatched 404 and the 405 are rendered with the mapped views", async () =>
    {
        const harness = SessionKernelHarness.create({ viewRenderer: viewRenderer(), errorViews: errorViews({ default: StatusErrorView }) });

        harness.plainRoute("GET", "/page", (context) => context.response.text("page"));

        const notFound = await harness.send("/missing", { headers: { Accept: BROWSER_ACCEPT } });
        const notAllowed = await harness.send("/page", { method: "DELETE", headers: { Accept: BROWSER_ACCEPT } });

        expect([notFound.response.status, await notFound.response.text()]).toEqual([404, "<main data-view=\"status\">404 Not Found id=none</main>"]);
        expect(notAllowed.response.status).toBe(405);
        expect(await notAllowed.response.text()).toStartWith("<main data-view=\"status\">405 ");
    });

    test("a JSON client gets the JSON envelope, not the view", async () =>
    {
        const harness = SessionKernelHarness.create({ viewRenderer: viewRenderer(), errorViews: errorViews({ default: StatusErrorView }) });
        const sent = await harness.send("/missing", { headers: { Accept: "application/json" } });

        expect(sent.response.headers.get("Content-Type")).toStartWith("application/json");
        expect(await sent.response.json()).toMatchObject({ message: "404 Not Found" });
    });

    test("an error view cannot read the session of a request that has one, and the built-in page is sent in its place", async () =>
    {
        const harness = SessionKernelHarness.create({ viewRenderer: viewRenderer(), errorViews: errorViews({ 404: SessionReadingErrorView }) });

        harness.route("GET", "/remember", (context) =>
        {
            context.session.flashInput({ email: "visitor@example.test" });

            return context.response.text("remembered");
        });
        harness.route("GET", "/account", () =>
        {
            throw new NotFoundException();
        });

        // The first request flashes input, which the second request's
        // session holds as old input: a view given that session would
        // write it back into the page.
        const browser = harness.browser();

        await browser.send("/remember");

        const sent = await browser.send("/account", { headers: { Accept: BROWSER_ACCEPT } });
        const page = await sent.response.text();

        expect(sent.response.status).toBe(404);
        expect(page).toContain("<h1>404</h1>");
        expect(page).not.toContain("visitor@example.test");
        expect((await errorsCapturedBy(transport)).map((error) => (error.context as Readonly<Record<string, unknown>>)["view"])).toEqual(["SessionReadingErrorView"]);
    });

    test("the built-in page's style carries the request's nonce when the policy uses one, and no nonce when it does not", async () =>
    {
        const withNonce = new SecurityHeaderStamper(
            new SecurityHeadersConfigurationNormaliser().normalise({ contentSecurityPolicy: { policy: NONCE_POLICY } } as never)
        );
        const nonced = SessionKernelHarness.create({
            viewRenderer: viewRenderer(),
            securityHeaderStamper: withNonce,
            contentSecurityPolicyUsesNonce: true,
        });
        const plain = SessionKernelHarness.create({ viewRenderer: viewRenderer(), securityHeaderStamper: SecurityHeaderStamper.withDefaultPolicy() });

        const noncedPage = await nonced.send("/missing", { headers: { Accept: BROWSER_ACCEPT } });
        const plainPage = await plain.send("/missing", { headers: { Accept: BROWSER_ACCEPT } });
        const nonce = /'nonce-([^']+)'/u.exec(noncedPage.response.headers.get("Content-Security-Policy") ?? "")?.[1];

        expect(nonce).toBeDefined();
        expect(await noncedPage.response.text()).toContain(`<style nonce="${nonce}">`);
        expect(await plainPage.response.text()).toContain("<style>");
    });

    test("a mapped view is given the request's id while error responses show it, and null when they do not", async () =>
    {
        const pageFor = async (requestIdPolicy: RequestIdPolicy): Promise<string> =>
        {
            const router = new Router();
            const serviceContainer = createTestServiceContainer();
            const kernel = createTestHttpKernel(router.compile(serviceContainer), new MiddlewareGlobalRegistry(), null, {
                serviceContainer: serviceContainer,
                viewRenderer: viewRenderer(),
                errorViews: errorViews({ 404: StatusErrorView }),
                requestIdPolicy: requestIdPolicy,
            });
            const context: Context = testContext(new Request("http://app.test/missing", { headers: { Accept: BROWSER_ACCEPT } }), {
                requestId: "req-7",
            });

            return await (await kernel.handle(context)).text();
        };

        expect(await pageFor(RequestIdPolicy.standard())).toBe("<main data-view=\"status\">404 Not Found id=req-7</main>");
        expect(await pageFor(RequestIdPolicy.fromConfig({ errorResponses: false }))).toBe("<main data-view=\"status\">404 Not Found id=none</main>");
    });

    test("when the built-in page itself fails, the client still gets the minimal JSON 500", async () =>
    {
        const renderer = viewRenderer();
        const harness = SessionKernelHarness.create({ viewRenderer: renderer });
        const renderSpy = spyOn(renderer, "renderWithContext").mockImplementation(() =>
        {
            throw new Error("the page cannot render");
        });

        try
        {
            harness.plainRoute("GET", "/explodes", () =>
            {
                throw new Error("the route failed");
            });

            const sent = await harness.send("/explodes", { headers: { Accept: BROWSER_ACCEPT } });

            expect(sent.response.status).toBe(500);
            expect(sent.response.headers.get("Content-Type")).toStartWith("application/json");
            expect(await sent.response.text()).not.toContain("the route failed");
        }
        finally
        {
            renderSpy.mockRestore();
        }
    });

    describe("declared on a kernel definition", () =>
    {
        let applicationRoot: string;

        beforeEach(() =>
        {
            applicationRoot = mkdtempSync(joinPath(tmpdir(), "voltis-error-views-"));
        });

        afterEach(() =>
        {
            rmSync(applicationRoot, { recursive: true, force: true });
        });

        test("a map that cannot be used fails the boot as the definition registers it", () =>
        {
            class MisconfiguredHttpKernel extends HttpKernelDefinition
            {
                protected override readonly errorViews = { 399: StatusErrorView } as unknown as ErrorViewDefinitions;
            }

            const application = new Application({ basePath: applicationRoot });

            expect(() => new MisconfiguredHttpKernel().register(application)).toThrow(InvalidErrorViewMappingError);
        });
    });
});
