import { describe, expect, test } from "bun:test";
import { LifecycleAppFixture } from "../Support/LifecycleAppFixture";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";

/**
 * HEAD semantics over a real socket (RFC 9110 §9.3.2): a HEAD response carries
 * the same status and headers a GET would, but no message body.
 *
 * The `/resource` route returns a non-empty JSON body for GET. The kernel
 * recognises the HEAD method when finalising the response and replaces the
 * body with `null` while leaving the status and headers (including the
 * GET-derived `Content-Type`) intact. These tests pin the contrast: GET sees
 * the body; HEAD sees the identical status and `Content-Type` with the body
 * stripped.
 */
describe("HTTP HEAD request body stripping (feature)", () => {
    FeatureTestHarness.installIsolation();

    test("GET /resource returns the full non-empty JSON body and a JSON Content-Type", async () => {
        const featureApp = await LifecycleAppFixture.serve();

        const response = await featureApp.fetch("/resource");

        expect(response.status).toBe(200);
        expect(response.headers.get("Content-Type")).toContain("application/json");
        expect(await response.json()).toEqual({ resource: "fixed-resource-body" });
    });

    test("HEAD /resource returns 200 with the body stripped to empty while the Content-Type is preserved", async () => {
        const featureApp = await LifecycleAppFixture.serve();

        const response = await featureApp.fetch("/resource", { method: "HEAD" });

        // Same status a GET to this body-bearing route produces.
        expect(response.status).toBe(200);

        // The GET-derived representation header survives — a HEAD response must
        // advertise the same Content-Type the equivalent GET would, so a client
        // can learn the representation metadata without transferring the body.
        expect(response.headers.get("Content-Type")).toContain("application/json");

        // The body itself is gone. This is the HEAD-specific kernel behaviour:
        // the same handler ran and produced the JSON, then the body was stripped
        // to null on the way out because the method was HEAD.
        expect(await response.text()).toBe("");
    });
});
