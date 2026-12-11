import { describe, expect, test } from "bun:test";
import { CorsConfigurationNormaliser } from "#voltis/modules/Http/Cors/CorsConfigurationNormaliser";
import { CorsRequestProcessor } from "#voltis/modules/Http/Cors/CorsRequestProcessor";
import { HttpMethod } from "#voltis/modules/Http/Enums/HttpMethod";
import { Router } from "#voltis/modules/Http/Routing/Router";

/**
 * `CorsConfigurationNormaliser` checks a CORS policy, from `config/cors.ts`
 * or from a route's own `cors()`, and writes it in the form the CORS
 * middleware reads. Beside the shape of each list, it refuses the
 * combinations that would let another origin read a visitor's responses,
 * and refuses to expose the header a response carries the session's CSRF
 * token in, so no script on another origin can read the token.
 */

/** What only the refusal of the CSRF token's header says. */
const CSRF_HEADER_REFUSAL: string = "CORS exposed headers cannot contain 'X-CSRF-Token': it carries the session's CSRF token";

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

describe("CorsConfigurationNormaliser — the header that carries the CSRF token", () => {
    test.each([
        ["as the framework writes it", "X-CSRF-Token"],
        ["in lower case", "x-csrf-token"],
        ["in capitals", "X-CSRF-TOKEN"],
        ["in mixed case", "X-Csrf-Token"],
        ["with spaces around it", " X-Csrf-Token "],
        ["with tabs around it", "\tX-CSRF-Token\t"],
        ["with no-break spaces around it", "\u00A0X-CSRF-Token\u00A0"],
    ])("is refused among exposed headers %s, by the refusal that names the token", (_label, exposedName) => {
        expect(() => {
            new CorsConfigurationNormaliser().normalise({ origins: ["https://front.voltis.test"], exposedHeaders: ["X-Trace-Id", exposedName] });
        }).toThrow(CSRF_HEADER_REFUSAL);
    });

    test("is refused wherever it sits in the list, and when it is listed twice", () => {
        for (const exposedHeaders of [["X-CSRF-Token", "X-Trace-Id"], ["X-Trace-Id", "X-Request-Id", "x-csrf-token"], ["X-CSRF-Token", "X-CSRF-Token"]])
        {
            expect(() => {
                new CorsConfigurationNormaliser().normalise({ origins: ["https://front.voltis.test"], exposedHeaders: exposedHeaders });
            }).toThrow(CSRF_HEADER_REFUSAL);
        }
    });

    test.each([
        ["a Cyrillic letter that looks like a Latin one", "X-CSRF-Tok\u0435n"],
        ["the Kelvin sign, which lowers to a Latin k", "X-CSRF-To\u212Aen"],
        ["a zero-width space inside it", "X-CSRF-\u200BToken"],
    ])("a look-alike of it written with %s is refused too, by the header-name rule", (_label, exposedName) => {
        expect(() => {
            new CorsConfigurationNormaliser().normalise({ origins: ["https://front.voltis.test"], exposedHeaders: [exposedName] });
        }).toThrow("Invalid CORS exposed header name");
    });

    test("a header whose name only begins with it is another header, and may be exposed", () => {
        const normalised = new CorsConfigurationNormaliser().normalise({ origins: ["https://front.voltis.test"], exposedHeaders: ["X-CSRF-Token-Id"] });

        expect(normalised.exposedHeaders.values).toEqual(["X-CSRF-Token-Id"]);
    });

    test("is refused in the global policy config/cors.ts gives the CORS middleware", () => {
        expect(() => {
            new CorsRequestProcessor().configureGlobalPolicy({ origins: ["https://front.voltis.test"], exposedHeaders: ["X-CSRF-Token"] });
        }).toThrow(CSRF_HEADER_REFUSAL);
    });

    test("is refused on a route's own policy, as the route is declared", () => {
        const router = new Router();

        expect(() => {
            router.post("/orders", (context) => context.response.json({})).cors({ origins: ["https://front.voltis.test"], exposedHeaders: ["x-csrf-token"] });
        }).toThrow(CSRF_HEADER_REFUSAL);
    });
});
