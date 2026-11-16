import { describe, expect, test } from "bun:test";

import { SessionSchema } from "@voltis/modules/Session/SessionSchema";
import { SessionKernelHarness } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import { SessionTestWiring } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";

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
});
