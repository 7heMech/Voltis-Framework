import { describe, expect, test } from "bun:test";
import { CorsRequestProcessor } from "#voltis/modules/Http/Cors/CorsRequestProcessor";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import { Router } from "#voltis/modules/Http/Routing/Router";
import {
    createRequestContext,
} from "#voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";

describe("CorsRequestProcessor", () => {
    describe("handle", () => {
        test("returns after next() when no prepared CORS request state exists", async () => {
            const corsRequestProcessor = new CorsRequestProcessor();
            const context = createRequestContext("/health");
            let nextCallCount = 0;

            await corsRequestProcessor.handle(context, async () => {
                nextCallCount++;
                return context.response.text("Reached next.");
            });

            expect(nextCallCount).toBe(1);
            expect(context.response.status).toBe(HttpStatus.OK);
            expect(context.response.body).toBe("Reached next.");
        });

        test("returns after responding to a preflight request instead of calling next()", async () => {
            const corsRequestProcessor = new CorsRequestProcessor();
            const router = new Router();
            let nextCallCount = 0;

            corsRequestProcessor.configureGlobalPolicy({
                origins: ["http://frontend.voltis.test"],
                methods: "*",
                headers: "*",
            });

            router.post("/secure", (context) => {
                return context.response.text("Route handler reached.");
            });
            router.compile(createTestServiceContainer());

            const context = createRequestContext("/secure", {
                method: "OPTIONS",
                headers: {
                    Origin: "http://frontend.voltis.test",
                    "Access-Control-Request-Method": "POST",
                    "Access-Control-Request-Headers": "Authorization",
                },
            });
            const routeResolveResult = router.resolve(context);

            corsRequestProcessor.prepareRequestState(context, router, routeResolveResult);

            await corsRequestProcessor.handle(context, async () => {
                nextCallCount++;
                return context.response.text("Reached next.");
            });

            expect(nextCallCount).toBe(0);
            expect(context.response.status).toBe(HttpStatus.NO_CONTENT);
            expect(context.response.body).toBeNull();
            expect(context.response.headers.get("Access-Control-Allow-Origin")).toBe(
                "http://frontend.voltis.test"
            );
            expect(context.response.headers.get("Access-Control-Allow-Methods")).toBe("POST");
            expect(context.response.headers.get("Access-Control-Allow-Headers")).toBe("Authorization");
        });
    });

    describe("isPreflightShaped", () => {
        // The single source of the preflight shape (OPTIONS + Origin +
        // Access-Control-Request-Method), consumed by prepareRequestState
        // and by the HttpKernel's automatic OPTIONS courtesy. These pins
        // document the definition itself; the kernel- and CORS-flow
        // integration suites pin what each consumer does with it.
        test("matches an OPTIONS request carrying both Origin and Access-Control-Request-Method", () => {
            const context = createRequestContext("/secure", {
                method: "OPTIONS",
                headers: {
                    Origin: "http://frontend.voltis.test",
                    "Access-Control-Request-Method": "POST",
                },
            });

            expect(CorsRequestProcessor.isPreflightShaped(context.request)).toBe(true);
        });

        test("does not match an OPTIONS request missing Access-Control-Request-Method", () => {
            const context = createRequestContext("/secure", {
                method: "OPTIONS",
                headers: {
                    Origin: "http://frontend.voltis.test",
                },
            });

            expect(CorsRequestProcessor.isPreflightShaped(context.request)).toBe(false);
        });

        test("does not match an OPTIONS request missing Origin", () => {
            const context = createRequestContext("/secure", {
                method: "OPTIONS",
                headers: {
                    "Access-Control-Request-Method": "POST",
                },
            });

            expect(CorsRequestProcessor.isPreflightShaped(context.request)).toBe(false);
        });

        test("does not match a non-OPTIONS request carrying both preflight headers", () => {
            const context = createRequestContext("/secure", {
                method: "POST",
                headers: {
                    Origin: "http://frontend.voltis.test",
                    "Access-Control-Request-Method": "POST",
                },
            });

            expect(CorsRequestProcessor.isPreflightShaped(context.request)).toBe(false);
        });

        test("checks header presence only — an Origin that fails later validity parsing still counts towards the shape", () => {
            // Presence and validity are deliberately separate stages: the
            // shape gates which pipeline answers the request, while origin
            // validation happens inside preflight handling (an invalid
            // origin preflight is denied there, never given the kernel's
            // automatic OPTIONS courtesy).
            const context = createRequestContext("/secure", {
                method: "OPTIONS",
                headers: {
                    Origin: "   ",
                    "Access-Control-Request-Method": "POST",
                },
            });

            expect(CorsRequestProcessor.isPreflightShaped(context.request)).toBe(true);
        });
    });
});
