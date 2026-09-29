import { describe, expect, test } from "bun:test";
import { LifecycleAppFixture } from "../Support/LifecycleAppFixture";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";

/**
 * Transport-level request-body size enforcement, over a real socket.
 *
 * The composed lifecycle app sets `http.maxBodySize` to 1024 bytes. At boot
 * the framework forwards that ceiling to `Bun.serve`'s `maxRequestBodySize`,
 * so a body whose declared `Content-Length` exceeds it is rejected by Bun at
 * the transport layer with a terse 413 — before the Voltis fetch handler (and
 * therefore the framework's own negotiated 413 renderer) ever runs. These
 * tests pin that behaviour at the edge: an under-cap body reaches the handler
 * and round-trips, an over-cap body is stopped at the transport.
 */
describe("HTTP request body size limit (feature)", () => {
    FeatureTestHarness.installIsolation();

    test("a POST body comfortably under the 1024-byte cap reaches the handler and round-trips with 200", async () => {
        const featureApp = await LifecycleAppFixture.serve();

        const payload = { note: "a".repeat(100) };
        const response = await featureApp.fetch("/echo", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
        });

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual(payload);
    });

    test("a POST body over the 1024-byte cap is rejected at the transport with 413, before the framework handler runs", async () => {
        const featureApp = await LifecycleAppFixture.serve();

        // ~1100 bytes of raw payload — comfortably over the fixture's 1024-byte
        // cap. Bun's `maxRequestBodySize` rejects it before the fetch handler.
        const response = await featureApp.fetch("/echo", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: "x".repeat(1100),
        });

        expect(response.status).toBe(413);

        // The transport ceiling answers with a bare 413: no body and no
        // Content-Type. The framework's own negotiated 413 (PayloadTooLargeException
        // rendered by the kernel) would carry a JSON envelope and a Content-Type
        // header — its absence is the signal that Bun stopped the request at the
        // transport, never handing it to Voltis.
        expect(await response.text()).toBe("");
        expect(response.headers.get("Content-Type")).toBeNull();
    });

    test("a far-oversized POST body is also rejected at the transport with 413", async () => {
        const featureApp = await LifecycleAppFixture.serve();

        // 4 KiB of payload — four times the cap, to confirm the ceiling holds
        // well beyond the boundary, not just for a marginal overshoot.
        const response = await featureApp.fetch("/echo", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ data: "x".repeat(4096) }),
        });

        expect(response.status).toBe(413);
        expect(await response.text()).toBe("");
    });
});
