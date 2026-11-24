import { describe, expect, test } from "bun:test";
import { join as joinPath } from "node:path";
import { InvalidErrorViewMappingError } from "@voltis/modules/Http/ExceptionHandling/Errors/InvalidErrorViewMappingError";
import { InvalidMethodSpoofingSettingError } from "@voltis/modules/Http/Config/InvalidMethodSpoofingSettingError";
import { HttpKernelDefinition } from "@voltis/modules/Http/HttpKernelDefinition";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";
import { LogFileReader } from "../Support/LogFileReader";
import type { LoggedEntry } from "../Support/LogFileReader";
import { ViewAppErrorView } from "../Support/ViewAppErrorView";
import { ViewAppFixture } from "../Support/ViewAppFixture";

/**
 * Views served by a real application over a socket: the `Pages` module
 * of the views scenario (`ViewAppFixture`), booted with the scenario's
 * HTTP kernel, which maps every error status to an error view, and its
 * content security policy, which needs a nonce.
 *
 * What is pinned here is the assembled surface: settings and the kernel's
 * error views crossing a real boot into a request, the fallback route
 * beside the router's own answers, and the links a view writes under the
 * address the app is configured with. Each piece's own rules are pinned
 * in its module.
 */

/** The start of the warning a redirect back logs when the referrer policy hides the page. */
const HIDDEN_PAGE_WARNING = "context.redirect.back() could not tell which page a request came from";

/** An HTTP kernel whose error view map holds a key that is no error status, which must fail the boot. */
class NonErrorStatusViewKernel extends HttpKernelDefinition
{
    protected override readonly errorViews = { 399: ViewAppErrorView };
}

/** Serves the views scenario, composed with `overrides`, with its own HTTP kernel. */
async function serveViewApp(overrides: Parameters<typeof ViewAppFixture.compose>[0] = {}): Promise<{ readonly app: FeatureApp; readonly root: string }>
{
    const root = await ViewAppFixture.compose(overrides);
    const app = await FeatureApp.serve(root, { kernels: ViewAppFixture.kernels() });

    return { app: app, root: root };
}

/** The value of the attribute `name` on the element whose id is `elementId`, read from a served page. */
function attributeOf(page: string, elementId: string, name: string): string | null
{
    const element = new RegExp(`<[a-z]+ [^>]*id="${elementId}"[^>]*>`, "u").exec(page)?.[0] ?? "";

    return new RegExp(`${name}="([^"]*)"`, "u").exec(element)?.[1] ?? null;
}

/** Whether a log record is the warning a redirect back logs when the referrer policy hides the page. */
function isHiddenPageWarning(entry: LoggedEntry): boolean
{
    return entry.level === "warn" && entry.message.startsWith(HIDDEN_PAGE_WARNING);
}

/** Whether a log record is the error the broken route's failure is logged as, for the request `requestId`. */
function isBrokenRouteFailureOf(requestId: string | null): (entry: LoggedEntry) => boolean
{
    return (entry) => entry.message === "Unhandled exception on GET /broken" && entry.extra["requestId"] === requestId;
}

describe("Views served over a socket (feature)", () =>
{
    FeatureTestHarness.installIsolation();

    test("a view a route renders arrives as an escaped HTML page whose style tag carries the nonce the policy header names", async () =>
    {
        const app = await FeatureApp.serve(await ViewAppFixture.compose(), { kernels: ViewAppFixture.kernels() });

        const response = await app.fetch("/welcome?name=%3Cb%3EAda%3C%2Fb%3E");
        const page = await response.text();
        const policy = response.headers.get("Content-Security-Policy") ?? "";
        const policyNonce = /'nonce-([^']+)'/u.exec(policy)?.[1] ?? null;

        expect(response.status).toBe(200);
        expect(response.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
        expect(page).toContain("<h1>Welcome, &lt;b&gt;Ada&lt;/b&gt;</h1>");
        expect(policyNonce).not.toBeNull();
        expect(page).toContain(`<style nonce="${policyNonce}">`);
    });

    describe("error views, through the kernel's map", () =>
    {
        test("a page request for a path with no route, sent with a method the fallback never answers, gets the mapped view with the status's message and the request's id", async () =>
        {
            const { app } = await serveViewApp();

            const response = await app.fetch("/nowhere", { method: "POST", headers: { Accept: "text/html" } });
            const page = await response.text();

            expect(response.status).toBe(404);
            expect(response.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
            expect(page).toContain("<h1>The view app's error page</h1>");
            expect(page).toContain("<p>Not Found</p>");
            expect(page).toContain(`<footer>${response.headers.get("X-Request-Id")}</footer>`);
            expect(page).not.toContain("The fallback page.");
        });

        test("a route that throws answers a page request with the mapped view, showing the generic message and never the error's own", async () =>
        {
            const { app } = await serveViewApp();

            const response = await app.fetch("/broken", { headers: { Accept: "text/html" } });
            const page = await response.text();

            expect(response.status).toBe(500);
            expect(page).toContain("<title>Error 500</title>");
            expect(page).toContain("<p>Internal Server Error</p>");
            expect(page).toContain(`<footer>${response.headers.get("X-Request-Id")}</footer>`);
            expect(page).not.toContain("fails on purpose");
        });
    });

    describe("the fallback route, beside the router's own answers", () =>
    {
        test("a page request for a path with no route gets the fallback's page, with a 404 and Vary: Accept", async () =>
        {
            const { app } = await serveViewApp();

            const response = await app.fetch("/nowhere", { headers: { Accept: "text/html" } });

            expect(response.status).toBe(404);
            expect(response.headers.get("Vary")).toBe("Accept");
            expect(await response.text()).toContain("<p>The fallback page.</p>");
        });

        test("a HEAD for that page gets the same status and headers with no body", async () =>
        {
            const { app } = await serveViewApp();

            const response = await app.fetch("/nowhere", { method: "HEAD", headers: { Accept: "text/html" } });

            expect([response.status, response.headers.get("Vary"), response.headers.get("Content-Type")]).toEqual([404, "Accept", "text/html; charset=utf-8"]);
            expect(await response.text()).toBe("");
        });

        test("a JSON client asking for the same path gets the JSON 404, never the fallback's page", async () =>
        {
            const { app } = await serveViewApp();

            const response = await app.fetch("/nowhere", { headers: { Accept: "application/json" } });

            expect(response.status).toBe(404);
            expect(response.headers.get("Vary")).toBe("Accept");
            expect(await response.json()).toEqual({ code: "not_found", message: "404 Not Found", requestId: response.headers.get("X-Request-Id") });
        });

        test("a page request for a path whose only route takes another method gets that path's 405, with its Allow header, never the fallback's page", async () =>
        {
            const { app } = await serveViewApp();

            const response = await app.fetch("/submit", { headers: { Accept: "text/html" } });
            const page = await response.text();

            expect(response.status).toBe(405);
            expect(response.headers.get("Allow")).toBe("POST, OPTIONS");
            expect(page).toContain("<p>Method Not Allowed</p>");
            expect(page).not.toContain("The fallback page.");
        });
    });

    describe("the links a view writes", () =>
    {
        test("for an app at its origin, a named route and a path are written as paths from the root, and a full URL on app.url", async () =>
        {
            const { app } = await serveViewApp();

            const page = await (await app.fetch("/links")).text();

            expect(attributeOf(page, "named", "href")).toBe("/welcome");
            expect(attributeOf(page, "path", "href")).toBe("/welcome?name=Ada");
            expect(page).toContain("<link rel=\"canonical\" href=\"http://127.0.0.1/links\">");
        });

        test("for an app whose app.url has a path, every link a view writes goes under that path, whatever address the request reached", async () =>
        {
            const { app } = await serveViewApp(ViewAppFixture.withAppConfig("app-under-path.ts"));

            const page = await (await app.fetch("/links")).text();

            expect(attributeOf(page, "named", "href")).toBe("/shop/welcome");
            expect(attributeOf(page, "path", "href")).toBe("/shop/welcome?name=Ada");
            expect(page).toContain("<link rel=\"canonical\" href=\"http://127.0.0.1/shop/links\">");
        });
    });

    describe("http.allowMethodSpoofing, through a real boot", () =>
    {
        test("left out, a POST naming _method=PUT reaches the POST route, as a POST", async () =>
        {
            const { app } = await serveViewApp();

            const response = await app.fetch("/spoofed?_method=PUT", { method: "POST", headers: { Accept: "application/json" } });

            expect(await response.json()).toEqual({ route: "POST", method: "POST", sentMethod: "POST" });
        });

        test("on, the same request reaches the PUT route, handled as a PUT, while the method that was sent stays POST", async () =>
        {
            const { app } = await serveViewApp(ViewAppFixture.withHttpConfig("http-spoofing-on.ts"));

            const response = await app.fetch("/spoofed?_method=PUT", { method: "POST", headers: { Accept: "application/json" } });

            expect(await response.json()).toEqual({ route: "PUT", method: "PUT", sentMethod: "POST" });
        });

        test("a value that is not a boolean fails the boot, naming the value", async () =>
        {
            const root = await ViewAppFixture.compose(ViewAppFixture.withHttpConfig("http-spoofing-invalid.ts"));

            const failure = await FailureCapture.rejection(
                async () => await FeatureApp.boot(root, { kernels: ViewAppFixture.kernels() }),
                InvalidMethodSpoofingSettingError
            );

            expect(failure.code).toBe("http-invalid-method-spoofing-setting");
            expect(failure.message).toBe("The 'http.allowMethodSpoofing' config value must be true or false, but got 'yes'.");
        });
    });

    test("an error view map with a key that is no error status fails the boot, naming the key", async () =>
    {
        const root = await ViewAppFixture.compose();

        const failure = await FailureCapture.rejection(
            async () => await FeatureApp.boot(root, { kernels: { http: new NonErrorStatusViewKernel() } }),
            InvalidErrorViewMappingError
        );

        expect(failure.code).toBe("http-invalid-error-view-mapping");
        expect(failure.message).toStartWith("The errorViews entry '399' on the HTTP kernel cannot be used");
    });

    describe("the referrer policy and the redirect back, through a real boot", () =>
    {
        test("under the default policy, a Referer naming a page of the app is followed, and one naming only the app's address goes to its home page", async () =>
        {
            const { app } = await serveViewApp();

            const toPage = await app.fetch("/back", { method: "POST", redirect: "manual", headers: { Referer: "http://127.0.0.1/welcome?name=Ada" } });
            const toHome = await app.fetch("/back", { method: "POST", redirect: "manual", headers: { Referer: "http://127.0.0.1/" } });

            expect([toPage.status, toPage.headers.get("Location")]).toEqual([302, "http://127.0.0.1/welcome?name=Ada"]);
            expect([toHome.status, toHome.headers.get("Location")]).toEqual([302, "http://127.0.0.1/"]);
        });

        test("under no-referrer, a Referer naming only the app's address names no page, so the redirect goes to its fallback", async () =>
        {
            const { app } = await serveViewApp(ViewAppFixture.withHttpConfig("http-no-referrer.ts"));

            const response = await app.fetch("/back", { method: "POST", redirect: "manual", headers: { Referer: "http://127.0.0.1/" } });

            expect([response.status, response.headers.get("Location"), response.headers.get("Referrer-Policy")]).toEqual([
                302,
                "http://127.0.0.1/form-fallback",
                "no-referrer",
            ]);
        });

        test("its warning is never logged at boot, nor by a request that redirects nobody back, and is logged once, from the first redirect it affects", async () =>
        {
            const { app, root } = await serveViewApp({ ...ViewAppFixture.withHttpConfig("http-no-referrer.ts"), ...ViewAppFixture.withJsonLogFile() });
            const logFile = joinPath(root, "storage/logs/app.log");

            // Each wait reads through the broken route's failure, logged by
            // a request sent after the ones before it.
            const beforeAnyBack = await app.fetch("/broken", { headers: { Accept: "text/html" } });
            const bootAndFirstRequest = await LogFileReader.entriesThrough(
                logFile,
                "the first broken request's failure",
                isBrokenRouteFailureOf(beforeAnyBack.headers.get("X-Request-Id"))
            );

            await app.fetch("/back", { method: "POST", redirect: "manual", headers: { Referer: "http://127.0.0.1/" } });
            await app.fetch("/back", { method: "POST", redirect: "manual", headers: { Referer: "http://127.0.0.1/" } });

            const afterTwoBacks = await app.fetch("/broken", { headers: { Accept: "text/html" } });
            const everything = await LogFileReader.entriesThrough(
                logFile,
                "the second broken request's failure",
                isBrokenRouteFailureOf(afterTwoBacks.headers.get("X-Request-Id"))
            );
            const warnings = everything.filter(isHiddenPageWarning);

            expect(bootAndFirstRequest.some((entry) => entry.message === "Application running...")).toBe(true);
            expect(bootAndFirstRequest.filter(isHiddenPageWarning)).toEqual([]);
            expect(warnings).toHaveLength(1);
            expect(warnings[0]?.context).toEqual({ method: "POST", path: "/back", referrerPolicy: "no-referrer" });
        });
    });
});
