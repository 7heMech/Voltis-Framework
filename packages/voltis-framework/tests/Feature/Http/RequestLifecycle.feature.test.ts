import { describe, expect, test } from "bun:test";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";

describe("HTTP request lifecycle (feature)", () => {
    FeatureTestHarness.installIsolation();

    test("serve() binds an ephemeral port and a real GET /hello returns 200 JSON through the full stack", async () => {
        const featureApp = await FeatureApp.serve("minimal-app");

        // The fixture's app.port defaults to 0, so the OS assigns a real
        // ephemeral port, surfaced through the framework's bound-address API.
        // baseUrl is the framework's own bound URL, not a hardcoded loopback
        // address.
        expect(featureApp.app.serverPort).toBeGreaterThan(0);
        expect(featureApp.baseUrl).toBe(featureApp.app.serverUrl);

        // Real loopback round-trip through the booted server — request in,
        // HttpResponse out — exercising FeatureApp.serve / fetch / baseUrl end to end.
        const response = await featureApp.fetch("/hello");

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ message: "hello" });
    });
});
