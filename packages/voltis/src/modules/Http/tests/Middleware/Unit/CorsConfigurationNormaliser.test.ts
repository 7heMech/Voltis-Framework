import { describe, expect, test } from "bun:test";
import { CorsConfigurationNormaliser } from "@voltis/modules/Http/Cors/CorsConfigurationNormaliser";
import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";

describe("CorsConfigurationNormaliser", () => {
    describe("normalise", () => {
        test("canonicalises origins and deduplicates configured values", () => {
            const corsConfigurationNormaliser = new CorsConfigurationNormaliser();

            const normalisedCorsConfig = corsConfigurationNormaliser.normalise({
                origins: [
                    "https://frontend.voltis.test/",
                    "https://frontend.voltis.test",
                ],
                methods: [
                    HttpMethod.GET,
                    HttpMethod.GET,
                    HttpMethod.POST,
                ],
                headers: [
                    "Content-Type",
                    "content-type",
                    "Authorization",
                ],
                exposedHeaders: [
                    "X-Trace-Id",
                    "x-trace-id",
                ],
            });

            expect([...normalisedCorsConfig.origins.values]).toEqual([
                "https://frontend.voltis.test",
            ]);
            expect(normalisedCorsConfig.methods.orderedValues).toEqual([
                HttpMethod.GET,
                HttpMethod.POST,
            ]);
            expect(normalisedCorsConfig.headers.originalValues).toEqual([
                "Content-Type",
                "Authorization",
            ]);
            expect(normalisedCorsConfig.exposedHeaders.values).toEqual([
                "X-Trace-Id",
            ]);
        });

        test("rejects wildcard origins when credentials are enabled", () => {
            const corsConfigurationNormaliser = new CorsConfigurationNormaliser();

            expect(() => {
                corsConfigurationNormaliser.normalise({
                    origins: "*",
                    credentials: true,
                });
            }).toThrow("CORS cannot enable credentials while allowing all origins with '*'.");
        });

        test("rejects origins that include a path", () => {
            const corsConfigurationNormaliser = new CorsConfigurationNormaliser();

            expect(() => {
                corsConfigurationNormaliser.normalise({
                    origins: [
                        "https://frontend.voltis.test/app",
                    ],
                });
            }).toThrow("CORS origins must be origin-only values without paths, queries, or fragments");
        });
    });
});
