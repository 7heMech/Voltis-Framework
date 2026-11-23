import { describe, expect, test } from "bun:test";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";
import { ViewAppFixture } from "../Support/ViewAppFixture";

/**
 * Views served by a real application over a socket: the `Pages` module
 * of the views scenario (`ViewAppFixture`), booted with the scenario's
 * HTTP kernel and its content security policy, which needs a nonce.
 */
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
});
