import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

import { SecurityHeaderStamper } from "@voltis/modules/Http/SecurityHeaders/SecurityHeaderStamper";
import { SecurityHeadersConfigurationNormaliser } from "@voltis/modules/Http/SecurityHeaders/SecurityHeadersConfigurationNormaliser";
import { ensureTestLoggerBootstrapped } from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { SessionKernelHarness } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import { SessionTestWiring } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";
import { FrontEndBuildFiles } from "@voltis/modules/Testing/Internal/View/FrontEndBuildFiles";
import { AssetTagRenderer } from "@voltis/modules/View/Assets/AssetTagRenderer";
import { ViewRenderer } from "@voltis/modules/View/Rendering/ViewRenderer";
import { HtmlSanitiser } from "@voltis/modules/View/Sanitisation/HtmlSanitiser";

/**
 * While a Vite development server runs, in development, the kernel
 * passes its origin to the stamper with each response, which widens the
 * content security policy to reach it: an enforced policy and a
 * report-only one alike, an error response as well as a page. A policy
 * a handler wrote itself is its own and left as written, and outside
 * development, or with no server running, nothing is widened.
 */

const ORIGIN = "http://localhost:5173";
const POLICY = "default-src 'self'";

describe("the content security policy and a running development server, through the kernel", () =>
{
    SessionTestWiring.installIsolation();

    let applicationRoot: string;
    let files: FrontEndBuildFiles;

    beforeEach(() =>
    {
        ensureTestLoggerBootstrapped();
        applicationRoot = mkdtempSync(joinPath(tmpdir(), "voltis-policy-widening-"));
        files = new FrontEndBuildFiles(applicationRoot);
    });

    afterEach(() =>
    {
        rmSync(applicationRoot, { recursive: true, force: true });
    });

    function harnessFor(options: { readonly isDevelopment: boolean; readonly contentSecurityPolicy: unknown }): SessionKernelHarness
    {
        const stamper = new SecurityHeaderStamper(
            new SecurityHeadersConfigurationNormaliser().normalise({ contentSecurityPolicy: options.contentSecurityPolicy } as never)
        );
        const harness = SessionKernelHarness.create({
            viewRenderer: new ViewRenderer(
                new HtmlSanitiser(),
                AssetTagRenderer.forApplication({ applicationBasePath: applicationRoot, isDevelopment: options.isDevelopment })
            ),
            securityHeaderStamper: stamper,
            contentSecurityPolicyUsesNonce: stamper.policyUsesNonce,
        });

        harness.plainRoute("GET", "/page", (context) => context.response.html("<p>page</p>"));
        harness.plainRoute("GET", "/own-policy", (context) =>
        {
            context.response.setHeader("Content-Security-Policy", "default-src 'none'");

            return context.response.html("<p>own policy</p>");
        });

        return harness;
    }

    test("an enforced policy is widened to reach the development server", async () =>
    {
        files.writeHotFile(ORIGIN);

        const sent = await harnessFor({ isDevelopment: true, contentSecurityPolicy: { policy: POLICY } }).send("/page");

        expect(sent.response.headers.get("Content-Security-Policy")).toContain(`script-src 'self' ${ORIGIN}`);
        expect(sent.response.headers.get("Content-Security-Policy")).toContain("connect-src 'self' http://localhost:5173 ws://localhost:5173");
    });

    test("a report-only policy is widened under its own header name", async () =>
    {
        files.writeHotFile(ORIGIN);

        const sent = await harnessFor({ isDevelopment: true, contentSecurityPolicy: { policy: POLICY, reportOnly: true } }).send("/page");

        expect(sent.response.headers.get("Content-Security-Policy")).toBeNull();
        expect(sent.response.headers.get("Content-Security-Policy-Report-Only")).toContain(`script-src 'self' ${ORIGIN}`);
    });

    test("an error response is widened too, since every response is stamped as it is finalised", async () =>
    {
        files.writeHotFile(ORIGIN);

        const sent = await harnessFor({ isDevelopment: true, contentSecurityPolicy: { policy: POLICY } }).send("/missing", {
            headers: { Accept: "text/html" },
        });

        expect(sent.response.status).toBe(404);
        expect(sent.response.headers.get("Content-Security-Policy")).toContain(`style-src 'self' ${ORIGIN}`);
    });

    test("the origin is added before the nonce goes in, so a nonce policy keeps its nonce and gains the origin", async () =>
    {
        files.writeHotFile(ORIGIN);

        const sent = await harnessFor({ isDevelopment: true, contentSecurityPolicy: { policy: "script-src 'nonce-{csp-nonce}'" } }).send("/page");
        const header = sent.response.headers.get("Content-Security-Policy") ?? "";

        expect(header).toMatch(new RegExp(`^script-src 'nonce-[^']+' ${ORIGIN}; worker-src 'nonce-[^']+' ${ORIGIN} blob:$`, "u"));
        expect(header).not.toContain("{csp-nonce}");
    });

    test("a policy a handler wrote itself is left as written", async () =>
    {
        files.writeHotFile(ORIGIN);

        const sent = await harnessFor({ isDevelopment: true, contentSecurityPolicy: { policy: POLICY } }).send("/own-policy");

        expect(sent.response.headers.get("Content-Security-Policy")).toBe("default-src 'none'");
    });

    test("outside development a hot file on disk widens nothing", async () =>
    {
        files.writeHotFile(ORIGIN);

        const sent = await harnessFor({ isDevelopment: false, contentSecurityPolicy: { policy: POLICY } }).send("/page");

        expect(sent.response.headers.get("Content-Security-Policy")).toBe(POLICY);
    });

    test("in development with no development server running, nothing is widened", async () =>
    {
        const sent = await harnessFor({ isDevelopment: true, contentSecurityPolicy: { policy: POLICY } }).send("/page");

        expect(sent.response.headers.get("Content-Security-Policy")).toBe(POLICY);
    });
});
