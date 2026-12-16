import { describe, expect, test } from "bun:test";

import type { CorsConfig } from "#voltis/modules/Http/Cors/Types/CorsConfig";
import { SessionKernelHarness } from "#voltis/modules/Testing/Internal/Session/SessionKernelHarness";
import { SessionTestWiring } from "#voltis/modules/Testing/Internal/Session/SessionTestWiring";

/**
 * A request a form's override turns into a PUT or a DELETE runs that
 * route, so CORS judges it as that method: the methods another origin
 * may use name the routes it may reach. A preflight announces the method
 * of a request still to come, and is judged as the method that request
 * will be handled as, against the route that method runs. With overrides
 * off, the method announced is the method judged.
 */
const FRONT_END = "https://front.example.test";
const POLICY: CorsConfig = { origins: [FRONT_END], methods: ["GET", "POST", "PUT"], headers: "*", credentials: false };

function harnessWithRoutes(allowMethodSpoofing: boolean): SessionKernelHarness
{
    const harness = SessionKernelHarness.create({ cors: POLICY, allowMethodSpoofing: allowMethodSpoofing });

    for (const method of ["POST", "PUT", "DELETE"])
    {
        harness.plainRoute(method, "/items/1", (context) => context.response.json({ ran: context.request.method }));
    }

    return harness;
}

describe("CORS and the method a request is handled as", () =>
{
    SessionTestWiring.installIsolation();

    test("a POST handled as an allowed PUT gets the CORS headers", async () =>
    {
        const { response } = await harnessWithRoutes(true).send("/items/1?_method=PUT", { method: "POST", headers: { Origin: FRONT_END } });

        expect(await response.json()).toEqual({ ran: "PUT" });
        expect(response.headers.get("Access-Control-Allow-Origin")).toBe(FRONT_END);
    });

    test("a POST handled as a DELETE the policy does not allow gets no CORS headers, though a POST would", async () =>
    {
        const { response } = await harnessWithRoutes(true).send("/items/1?_method=DELETE", { method: "POST", headers: { Origin: FRONT_END } });

        expect(await response.json()).toEqual({ ran: "DELETE" });
        expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
    });

    test("with overrides off, the same POST stays a POST and is judged as one", async () =>
    {
        const { response } = await harnessWithRoutes(false).send("/items/1?_method=DELETE", { method: "POST", headers: { Origin: FRONT_END } });

        expect(await response.json()).toEqual({ ran: "POST" });
        expect(response.headers.get("Access-Control-Allow-Origin")).toBe(FRONT_END);
    });

    test("a preflight announcing a POST to an address naming DELETE is denied, since the request will run a DELETE", async () =>
    {
        const { response } = await harnessWithRoutes(true).send("/items/1?_method=DELETE", {
            method: "OPTIONS",
            headers: { Origin: FRONT_END, "Access-Control-Request-Method": "POST" },
        });

        expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
        expect(response.headers.get("Access-Control-Allow-Methods")).toBeNull();
    });

    test("a preflight announcing a POST to an address naming PUT is allowed, resolved against the PUT route", async () =>
    {
        const { response } = await harnessWithRoutes(true).send("/items/1?_method=PUT", {
            method: "OPTIONS",
            headers: { Origin: FRONT_END, "Access-Control-Request-Method": "POST" },
        });

        expect(response.headers.get("Access-Control-Allow-Origin")).toBe(FRONT_END);
        expect(response.headers.get("Access-Control-Allow-Methods")).toContain("PUT");
    });

    test("with overrides off, the announced POST is the method judged, and is allowed", async () =>
    {
        const { response } = await harnessWithRoutes(false).send("/items/1?_method=DELETE", {
            method: "OPTIONS",
            headers: { Origin: FRONT_END, "Access-Control-Request-Method": "POST" },
        });

        expect(response.headers.get("Access-Control-Allow-Origin")).toBe(FRONT_END);
    });
});
