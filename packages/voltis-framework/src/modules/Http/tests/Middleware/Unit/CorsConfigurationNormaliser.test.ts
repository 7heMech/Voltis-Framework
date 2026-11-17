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

        describe("the 'null' origin", () => {
            // Every opaque origin (a sandboxed iframe, a data: URL, a local
            // file) sends `Origin: null`, so allowing it with credentials
            // would let any such page read credentialed responses.
            const NULL_ORIGIN_REFUSAL = "CORS cannot enable credentials while allowing the 'null' origin";

            test("is refused when credentials are enabled", () => {
                const corsConfigurationNormaliser = new CorsConfigurationNormaliser();

                expect(() => {
                    corsConfigurationNormaliser.normalise({
                        origins: ["null"],
                        credentials: true,
                    });
                }).toThrow(NULL_ORIGIN_REFUSAL);
            });

            test("is refused with credentials even when listed beside a named origin, and written with surrounding spaces", () => {
                const corsConfigurationNormaliser = new CorsConfigurationNormaliser();

                expect(() => {
                    corsConfigurationNormaliser.normalise({
                        origins: ["https://frontend.voltis.test", " null "],
                        credentials: true,
                    });
                }).toThrow(NULL_ORIGIN_REFUSAL);
            });

            test("is still allowed without credentials, where no response carries the visitor's cookies", () => {
                const corsConfigurationNormaliser = new CorsConfigurationNormaliser();

                const normalisedCorsConfig = corsConfigurationNormaliser.normalise({
                    origins: ["https://frontend.voltis.test", "null"],
                });

                expect([...normalisedCorsConfig.origins.values]).toEqual([
                    "https://frontend.voltis.test",
                    "null",
                ]);
                expect(normalisedCorsConfig.credentials).toBe(false);
            });

            test("does not refuse a named origin with credentials, so the refusal is specific to 'null'", () => {
                const corsConfigurationNormaliser = new CorsConfigurationNormaliser();

                const normalisedCorsConfig = corsConfigurationNormaliser.normalise({
                    origins: ["https://frontend.voltis.test"],
                    credentials: true,
                });

                expect(normalisedCorsConfig.credentials).toBe(true);
            });

            test("is refused as an invalid origin in any other spelling, so no spelling slips past the credentials check", () => {
                const corsConfigurationNormaliser = new CorsConfigurationNormaliser();

                expect(() => {
                    corsConfigurationNormaliser.normalise({
                        origins: ["NULL"],
                        credentials: true,
                    });
                }).toThrow("Invalid CORS origin: NULL");
            });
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

        test("rejects an empty origins array", () => {
            const corsConfigurationNormaliser = new CorsConfigurationNormaliser();

            expect(() => {
                corsConfigurationNormaliser.normalise({
                    origins: [],
                });
            }).toThrow("CORS origins must contain at least one origin or use '*'.");
        });

        test("rejects origins with a query string", () => {
            const corsConfigurationNormaliser = new CorsConfigurationNormaliser();

            expect(() => {
                corsConfigurationNormaliser.normalise({
                    origins: ["https://frontend.voltis.test?ref=abc"],
                });
            }).toThrow("CORS origins must be origin-only values without paths, queries, or fragments");
        });

        test("rejects origins with a hash fragment", () => {
            const corsConfigurationNormaliser = new CorsConfigurationNormaliser();

            expect(() => {
                corsConfigurationNormaliser.normalise({
                    origins: ["https://frontend.voltis.test#section"],
                });
            }).toThrow("CORS origins must be origin-only values without paths, queries, or fragments");
        });

        test("rejects a wildcard value placed inside an origins array", () => {
            const corsConfigurationNormaliser = new CorsConfigurationNormaliser();

            expect(() => {
                corsConfigurationNormaliser.normalise({
                    origins: ["https://frontend.voltis.test", "*"],
                });
            }).toThrow("CORS wildcard origins must use '*' directly, not inside an origins array.");
        });

        test("rejects header names containing invalid characters", () => {
            const corsConfigurationNormaliser = new CorsConfigurationNormaliser();

            expect(() => {
                corsConfigurationNormaliser.normalise({
                    origins: ["https://frontend.voltis.test"],
                    headers: ["X Test"],
                });
            }).toThrow("Invalid CORS header name: X Test");
        });

        test("rejects a negative maxAge value", () => {
            const corsConfigurationNormaliser = new CorsConfigurationNormaliser();

            expect(() => {
                corsConfigurationNormaliser.normalise({
                    origins: ["https://frontend.voltis.test"],
                    maxAge: -1,
                });
            }).toThrow("CORS maxAge must be a non-negative integer.");
        });

        test("rejects a non-integer maxAge value", () => {
            const corsConfigurationNormaliser = new CorsConfigurationNormaliser();

            expect(() => {
                corsConfigurationNormaliser.normalise({
                    origins: ["https://frontend.voltis.test"],
                    maxAge: 1.5,
                });
            }).toThrow("CORS maxAge must be a non-negative integer.");
        });
    });
});
