import { describe, expect, test } from "bun:test";

import { Context } from "@voltis/modules/Http/Context";
import { HttpRequest } from "@voltis/modules/Http/HttpRequest";

describe("HttpRequest", () => {
    describe("ip getter", () => {
        test("returns null when no remote IP is supplied at construction (default test scenario)", () => {
            // Tests typically build requests without a real socket — the IP
            // must be `null`, not undefined or an empty string. Callers that
            // include the IP in log output rely on `null` to skip the field.
            const request = HttpRequest.fromBunRequest(new Request("https://voltis.test/users"));

            expect(request.ip).toBeNull();
        });

        test("returns the explicit remote IP when one is supplied via fromBunRequest", () => {
            // Production sets the IP at the server level via
            // `server.requestIP(request).address` — verify the value flows
            // through without modification.
            const request = HttpRequest.fromBunRequest(
                new Request("https://voltis.test/users"),
                "203.0.113.42"
            );

            expect(request.ip).toBe("203.0.113.42");
        });

        test("returns the IPv6 address verbatim — no normalisation", () => {
            // We do not coerce, lowercase, or strip brackets. Whatever Bun
            // gives us is what callers see.
            const request = HttpRequest.fromBunRequest(
                new Request("https://voltis.test/x"),
                "2001:db8::1"
            );

            expect(request.ip).toBe("2001:db8::1");
        });

        test("Context.create threads the remote IP through to request.ip", () => {
            // The HttpServer hands the IP to Context.create, which constructs
            // the HttpRequest. This integration check confirms the chain is
            // intact without spinning up a real Bun server.
            const context = Context.create(new Request("https://voltis.test/orders"), "198.51.100.7");

            expect(context.request.ip).toBe("198.51.100.7");
        });

        test("Context.create defaults the remote IP to null when omitted", () => {
            const context = Context.create(new Request("https://voltis.test/orders"));

            expect(context.request.ip).toBeNull();
        });

        test("Context.create accepts an explicit null remoteIp parameter without altering behaviour", () => {
            const context = Context.create(new Request("https://voltis.test/orders"), null);

            expect(context.request.ip).toBeNull();
        });
    });
});
