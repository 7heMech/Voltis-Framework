import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { SecurityHeaderStamper } from "@voltis/modules/Http/SecurityHeaders/SecurityHeaderStamper";
import { SecurityHeadersConfigurationNormaliser } from "@voltis/modules/Http/SecurityHeaders/SecurityHeadersConfigurationNormaliser";
import { flushTestLogger, installCapturingLogger } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { CapturingTransport } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { SessionKernelHarness } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import { SessionTestWiring } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";
import { html } from "@voltis/modules/View/Helpers/html";
import { raw } from "@voltis/modules/View/Helpers/raw";
import { ViewRenderer } from "@voltis/modules/View/Rendering/ViewRenderer";
import { HtmlSanitiser } from "@voltis/modules/View/Sanitisation/HtmlSanitiser";
import type { Template } from "@voltis/modules/View/Template";
import { View } from "@voltis/modules/View/View";

/**
 * Under a content security policy that names `'nonce-{csp-nonce}'`,
 * each response's header carries a fresh nonce, and the inline tags a
 * view's own templates write carry the same one, so the page's own
 * scripts and styles run and nothing injected does. HTML the view
 * trusts as it is never gains one, and a JSON data block never needs
 * one. The nonce appears in the header and on tags, and nowhere else.
 */
const NONCE_POLICY = "default-src 'self'; script-src 'self' 'nonce-{csp-nonce}'; style-src 'nonce-{csp-nonce}'";

class NoncedPageView extends View
{
    public render(): Template
    {
        return html`<style>p{}</style><script>run()</script>${ raw("<script>trusted()</script>") }${ this.jsonDataBlock("data", { a: 1 }) }`;
    }
}

function stamperFor(contentSecurityPolicy: unknown): SecurityHeaderStamper
{
    return new SecurityHeaderStamper(new SecurityHeadersConfigurationNormaliser().normalise({ contentSecurityPolicy: contentSecurityPolicy } as never));
}

function harnessFor(contentSecurityPolicy: unknown): SessionKernelHarness
{
    const stamper = stamperFor(contentSecurityPolicy);
    const harness = SessionKernelHarness.create({
        viewRenderer: new ViewRenderer(new HtmlSanitiser()),
        securityHeaderStamper: stamper,
        contentSecurityPolicyUsesNonce: stamper.policyUsesNonce,
    });

    harness.plainRoute("GET", "/page", (context) => context.response.view(NoncedPageView));
    harness.plainRoute("GET", "/own-policy", (context) =>
    {
        context.response.setHeader("Content-Security-Policy", "default-src 'none'");

        return context.response.view(NoncedPageView);
    });

    return harness;
}

function nonceIn(policy: string | null): string | null
{
    return /'nonce-([^']+)'/u.exec(policy ?? "")?.[1] ?? null;
}

describe("the nonce on the policy header and on a view's tags", () =>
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

    test("the header and every tag of the view's own templates carry the same nonce, and trusted HTML and a JSON block carry none", async () =>
    {
        const { response } = await harnessFor({ policy: NONCE_POLICY }).send("/page");
        const nonce = nonceIn(response.headers.get("Content-Security-Policy"));

        expect(nonce).not.toBeNull();
        expect(await response.text()).toBe(
            `<style nonce="${nonce}">p{}</style><script nonce="${nonce}">run()</script><script>trusted()</script>`
            + "<script type=\"application/json\" id=\"data\">{\"a\":1}</script>"
        );
    });

    test("each request gets a nonce of its own", async () =>
    {
        const harness = harnessFor({ policy: NONCE_POLICY });
        const first = await harness.send("/page");
        const second = await harness.send("/page");

        expect(nonceIn(first.response.headers.get("Content-Security-Policy")))
            .not.toBe(nonceIn(second.response.headers.get("Content-Security-Policy")));
    });

    test("a response stamped a second time keeps the nonce it was given first", async () =>
    {
        const stamper = stamperFor({ policy: NONCE_POLICY });
        const harness = harnessFor({ policy: NONCE_POLICY });
        const { context, response } = await harness.send("/page");

        // The header is taken off, so the second stamp writes it afresh.
        context.response.headers.delete("Content-Security-Policy");
        stamper.stampResponse(context, context.response);

        expect(nonceIn(context.response.headers.get("Content-Security-Policy"))).toBe(nonceIn(response.headers.get("Content-Security-Policy")));
        expect(context.cspNonce).toBe(nonceIn(response.headers.get("Content-Security-Policy")) ?? "");
    });

    test("with no placeholder in the policy, neither the header nor any tag carries a nonce", async () =>
    {
        const { response } = await harnessFor({ policy: "default-src 'self'" }).send("/page");

        expect(response.headers.get("Content-Security-Policy")).toBe("default-src 'self'");
        expect(await response.text()).not.toContain("nonce=");
    });

    test("a report-only policy carries the nonce in its own header", async () =>
    {
        const { response } = await harnessFor({ policy: NONCE_POLICY, reportOnly: true }).send("/page");
        const nonce = nonceIn(response.headers.get("Content-Security-Policy-Report-Only"));

        expect(response.headers.get("Content-Security-Policy")).toBeNull();
        expect(nonce).not.toBeNull();
        expect(await response.text()).toContain(`<style nonce="${nonce}">`);
    });

    test("a policy a handler wrote is left as written", async () =>
    {
        const { response } = await harnessFor({ policy: NONCE_POLICY }).send("/own-policy");

        expect(response.headers.get("Content-Security-Policy")).toBe("default-src 'none'");
    });

    test("a response the server builds itself, with no request behind it, gets a fresh nonce each time", () =>
    {
        const stamper = stamperFor({ policy: NONCE_POLICY });
        const first = new Headers();
        const second = new Headers();

        stamper.applyToHeaders(first, false);
        stamper.applyToHeaders(second, false);

        expect(nonceIn(first.get("Content-Security-Policy"))).toMatch(/^[A-Za-z0-9+/]{22}==$/u);
        expect(nonceIn(first.get("Content-Security-Policy"))).not.toBe(nonceIn(second.get("Content-Security-Policy")));
    });

    test("no log record of the request holds the nonce", async () =>
    {
        const harness = harnessFor({ policy: NONCE_POLICY });

        harness.plainRoute("GET", "/blocked", (context) => context.response.view(class extends View
        {
            public render(): Template
            {
                return html`<a href="${ "javascript:x" }">x</a><style>p{}</style>`;
            }
        }));

        const { response } = await harness.send("/blocked");

        await flushTestLogger();

        const nonce = nonceIn(response.headers.get("Content-Security-Policy")) ?? "missing";

        expect(transport.records().length).toBeGreaterThan(0);
        expect(JSON.stringify(transport.records().map((record) => [record.message, record.context, record.extra]))).not.toContain(nonce);
    });
});
