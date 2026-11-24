import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { ReferringPagePolicy } from "@voltis/modules/Http/ReferringPagePolicy";
import { ReferrerPolicy } from "@voltis/modules/Http/SecurityHeaders/Enums/ReferrerPolicy";
import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";
import { flushTestLogger, installCapturingLogger, warningsCapturedBy } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { SessionBrowser } from "@voltis/modules/Testing/Internal/Session/SessionBrowser";
import { SessionKernelHarness } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import { SessionTestWiring } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";

/**
 * `context.redirect.back()` through a real kernel, with the application's
 * referrer policy reaching each request's redirector as the server hands
 * it over. Under a policy that hides the application's own paths, a
 * `Referer` naming only the application's address names no page, so the
 * visitor goes to the fallback, and the first redirect that does logs
 * one warning. Every other reason `back()` goes to its fallback logs
 * nothing, and under a policy that keeps paths the home page is a page.
 */
const APPLICATION_URL = SessionKernelHarness.APPLICATION_URL;
const WARNING_SENTENCE = "context.redirect.back() could not tell which page a request came from";

/** A harness under `policy`, whose POST /save and GET /page redirect back, with /cart as the fallback. */
function harnessUnder(policy: ReferringPagePolicy): SessionKernelHarness
{
    const harness = SessionKernelHarness.create({ referringPagePolicy: policy });

    harness.plainRoute("POST", "/save", (context) => context.redirect.back({ fallback: "/cart" }));
    harness.plainRoute("GET", "/page", (context) => context.redirect.back({ fallback: "/cart" }));

    return harness;
}

/** Where a request to `method path`, naming `referer` as the page it came from, is sent back to. */
async function locationAfter(harness: SessionKernelHarness, referer: string | null, options: { readonly method?: string; readonly path?: string } = {}): Promise<string | null>
{
    const sent = await harness.send(options.path ?? "/save", {
        method: options.method ?? "POST",
        headers: referer === null ? {} : { Referer: referer },
    });

    return sent.response.headers.get("Location");
}

describe("back() under the application's referrer policy", () =>
{
    SessionTestWiring.installIsolation();

    let transport: CapturingTransport;
    let restoreLogger: () => void;

    beforeEach(() =>
    {
        const capture = installCapturingLogger();

        transport = capture.transport;
        restoreLogger = capture.restore;
    });

    afterEach(() =>
    {
        restoreLogger();
    });

    async function backWarnings(): Promise<readonly string[]>
    {
        const warnings = await warningsCapturedBy(transport);

        return warnings.map((warning) => warning.message).filter((message) => message.includes(WARNING_SENTENCE));
    }

    describe("under a policy that hides the application's own paths", () =>
    {
        test.each([
            ["the application's address with its slash", `${APPLICATION_URL}/`],
            ["the application's address alone", APPLICATION_URL],
        ])("a Referer holding %s names no page: the visitor goes to the fallback, not the home page, and the warning is logged", async (_, referer) =>
        {
            const harness = harnessUnder(new ReferringPagePolicy(ReferrerPolicy.Origin));

            expect(await locationAfter(harness, referer)).toBe(`${APPLICATION_URL}/cart`);
            expect(await backWarnings()).toHaveLength(1);
        });

        test("no Referer, as no-referrer has a browser send, goes to the fallback and logs the warning", async () =>
        {
            const harness = harnessUnder(new ReferringPagePolicy(ReferrerPolicy.NoReferrer));

            expect(await locationAfter(harness, null)).toBe(`${APPLICATION_URL}/cart`);
            expect(await backWarnings()).toHaveLength(1);
        });

        test("the warning is logged once for the policy every request shares, however many redirects are affected", async () =>
        {
            const harness = harnessUnder(new ReferringPagePolicy(ReferrerPolicy.StrictOrigin));

            await locationAfter(harness, `${APPLICATION_URL}/`);
            await locationAfter(harness, null);
            await locationAfter(harness, APPLICATION_URL);

            expect(await backWarnings()).toHaveLength(1);
        });

        test.each([
            ["a path", `${APPLICATION_URL}/account`, `${APPLICATION_URL}/account`],
            ["only a query string", `${APPLICATION_URL}/?tab=2`, `${APPLICATION_URL}/?tab=2`],
        ])("a Referer that still carries %s, as a page with its own policy can have a browser send, is followed with no warning", async (_, referer, location) =>
        {
            const harness = harnessUnder(new ReferringPagePolicy(ReferrerPolicy.Origin));

            expect(await locationAfter(harness, referer)).toBe(location);
            expect(await backWarnings()).toEqual([]);
        });

        test.each([
            ["another site's address", "http://evil.test/"],
            ["a malformed header", "not a url"],
        ])("%s goes to the fallback with no warning, since the policy is not why the page is unknown", async (_, referer) =>
        {
            const harness = harnessUnder(new ReferringPagePolicy(ReferrerPolicy.Origin));

            expect(await locationAfter(harness, referer)).toBe(`${APPLICATION_URL}/cart`);
            expect(await backWarnings()).toEqual([]);
        });

        test("a Referer naming the request's own page, which the browser would request again, goes to the fallback with no warning", async () =>
        {
            const harness = harnessUnder(new ReferringPagePolicy(ReferrerPolicy.Origin));

            expect(await locationAfter(harness, `${APPLICATION_URL}/page`, { method: "GET", path: "/page" })).toBe(`${APPLICATION_URL}/cart`);
            expect(await backWarnings()).toEqual([]);
        });

        test("a form that failed validation is sent to the fallback, not back to the form, and the warning says so", async () =>
        {
            const harness = SessionKernelHarness.create({ referringPagePolicy: new ReferringPagePolicy(ReferrerPolicy.Origin) });

            harness.route("POST", "/subscribe", () =>
            {
                throw new ValidationException({ email: ["The email field is required."] });
            });

            const sent = await harness.send("/subscribe", {
                method: "POST",
                body: "email=",
                headers: {
                    "Accept": SessionBrowser.BROWSER_PAGE_ACCEPT,
                    "Content-Type": "application/x-www-form-urlencoded",
                    "Referer": `${APPLICATION_URL}/`,
                },
            });

            expect(sent.response.status).toBe(303);
            expect(sent.response.headers.get("Location")).toBe(`${APPLICATION_URL}/`);
            expect(await backWarnings()).toHaveLength(1);
        });
    });

    describe("under a policy that keeps the application's own paths", () =>
    {
        test("a Referer naming the application's address is the home page, and is followed", async () =>
        {
            const harness = harnessUnder(new ReferringPagePolicy(ReferrerPolicy.SameOrigin));

            expect(await locationAfter(harness, `${APPLICATION_URL}/`)).toBe(`${APPLICATION_URL}/`);
        });

        test.each([
            ["the default policy", ReferrerPolicy.StrictOriginWhenCrossOrigin],
            ["the header turned off", null],
        ])("under %s, no Referer goes to the fallback and nothing is logged", async (_, policy) =>
        {
            const harness = harnessUnder(new ReferringPagePolicy(policy));

            expect(await locationAfter(harness, null)).toBe(`${APPLICATION_URL}/cart`);

            await flushTestLogger();

            expect(transport.records().filter((record) => record.levelName === "WARN")).toEqual([]);
        });
    });
});
