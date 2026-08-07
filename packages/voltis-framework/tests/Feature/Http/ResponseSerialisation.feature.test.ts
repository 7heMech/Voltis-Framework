import { describe, expect, test } from "bun:test";
import { LifecycleAppFixture } from "../Support/LifecycleAppFixture";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";

/**
 * Response serialisation over a real socket: a non-GET verb carrying a JSON
 * body, and an explicit non-200 status code, both crossing the wire faithfully.
 *
 * `/echo` (POST) parses the request body and writes it back as the JSON
 * response — exercising the POST verb, body parsing, and JSON serialisation in
 * one round-trip. `/deliberate-status` returns its JSON with an explicit
 * `HttpStatus.ACCEPTED` (202), proving a handler-chosen non-200 status survives
 * to the client rather than collapsing to the 200 default.
 */
describe("HTTP response serialisation (feature)", () => {
    FeatureTestHarness.installIsolation();

    test("POST /echo round-trips a JSON body and answers 200 with the same JSON over the wire", async () => {
        const featureApp = await LifecycleAppFixture.serve();

        const payload = { message: "hello", count: 3, nested: { ok: true } };
        const response = await featureApp.fetch("/echo", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
        });

        expect(response.status).toBe(200);
        expect(response.headers.get("Content-Type")).toContain("application/json");
        expect(await response.json()).toEqual(payload);
    });

    test("GET /deliberate-status serialises its explicit 202 status code over the wire, not the 200 default", async () => {
        const featureApp = await LifecycleAppFixture.serve();

        const response = await featureApp.fetch("/deliberate-status");

        // The handler returns `context.response.json(body, HttpStatus.ACCEPTED)`.
        // A 202 here proves the handler-chosen status reached the client; a 200
        // would mean the explicit status was lost on the way out.
        expect(response.status).toBe(202);
        expect(await response.json()).toEqual({ teapot: false });
    });
});
