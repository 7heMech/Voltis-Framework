import { describe, expect, test } from "bun:test";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureFixtureComposer } from "../Support/FeatureFixtureComposer";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";

/**
 * Request ids as a client meets them, over a real loopback socket.
 *
 * The unit and integration tiers hold the policy, the kernel's header
 * and the error responses. What only an assembled app can prove is the
 * wiring between them: that a zero-config boot gives every request an id
 * of its own, and that the `http.requestId` block of `config/http.ts`
 * crosses boot → policy → server → kernel → default exception handler.
 *
 * The committed `minimal-app` fixture has no `requestId` block, so it
 * proves the defaults. The configured scenarios are composed over it,
 * each varying one setting.
 */

const UUID_VERSION_4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function composeWithHttpConfig(overrideFileName: string): Promise<string>
{
    return FeatureFixtureComposer.compose("minimal-app", {
        "config/http.ts": {
            copyFrom: FeatureFixtureComposer.overridePath("http-request-ids", overrideFileName),
        },
    });
}

describe("request ids over the wire (feature)", () => {
    FeatureTestHarness.installIsolation();

    test("with no configuration, every response carries an X-Request-Id of its own, on a served route and on an unmatched path alike", async () => {
        const app = await FeatureApp.serve("minimal-app");

        const served = await app.fetch("/hello");
        const unmatched = await app.fetch("/nowhere", { headers: { Accept: "application/json" } });
        const servedId = served.headers.get("X-Request-Id");
        const unmatchedId = unmatched.headers.get("X-Request-Id");

        expect(served.status).toBe(200);
        expect(unmatched.status).toBe(404);
        expect(servedId).toMatch(UUID_VERSION_4);
        expect(unmatchedId).toMatch(UUID_VERSION_4);
        expect(unmatchedId).not.toBe(servedId);
    });

    test("an error's JSON body names the same id its header does — a client can quote either, and they lead to the same request", async () => {
        const app = await FeatureApp.serve("minimal-app");
        const response = await app.fetch("/nowhere", { headers: { Accept: "application/json" } });

        expect(await response.json()).toEqual({
            code: "not_found",
            message: "404 Not Found",
            requestId: response.headers.get("X-Request-Id"),
        });
    });

    test("an error's HTML page shows the same id its header does", async () => {
        const app = await FeatureApp.serve("minimal-app");
        const response = await app.fetch("/nowhere", { headers: { Accept: "text/html" } });
        const requestId = response.headers.get("X-Request-Id");

        expect(requestId).toMatch(UUID_VERSION_4);
        expect(await response.text()).toContain(`<footer>Request ID: <code>${requestId}</code></footer>`);
    });

    test("http.requestId.errorResponses: false reaches the exception handler through a real boot — the header still carries the id, and neither error body shows it", async () => {
        const app = await FeatureApp.serve(await composeWithHttpConfig("http-request-id-off-error-responses.ts"));

        const jsonResponse = await app.fetch("/nowhere", { headers: { Accept: "application/json" } });
        const htmlResponse = await app.fetch("/nowhere", { headers: { Accept: "text/html" } });
        const htmlRequestId = htmlResponse.headers.get("X-Request-Id");

        expect(jsonResponse.headers.get("X-Request-Id")).toMatch(UUID_VERSION_4);
        expect(await jsonResponse.json()).toEqual({ code: "not_found", message: "404 Not Found" });

        expect(htmlRequestId).toMatch(UUID_VERSION_4);
        expect(await htmlResponse.text()).not.toContain(htmlRequestId ?? "");
    });

    test("http.requestId.enabled: false reaches the server through a real boot — no response carries a header, and no error body an id", async () => {
        const app = await FeatureApp.serve(await composeWithHttpConfig("http-request-id-disabled.ts"));

        const served = await app.fetch("/hello");
        const unmatched = await app.fetch("/nowhere", { headers: { Accept: "application/json" } });

        expect(served.headers.has("X-Request-Id")).toBe(false);
        expect(unmatched.headers.has("X-Request-Id")).toBe(false);
        expect(await unmatched.json()).toEqual({ code: "not_found", message: "404 Not Found" });
    });
});
