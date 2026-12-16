import { describe, expect, test } from "bun:test";
import { HttpMethod } from "#voltis/modules/Http/Enums/HttpMethod";
import { RegexRouteMatcher, type RegexRouteMatcherInput } from "#voltis/modules/Http/Routing/RegexRouteMatcher";
import { resolveCompiledRouteRecord } from "#voltis/modules/Http/Routing/Internal/CompiledRouteBucket";
import { materialiseMatchedRouteParameters } from "#voltis/modules/Http/Routing/Internal/CompiledRouteMatch";
import { createRouteDefinition } from "#voltis/modules/Testing/Internal/Http/RoutingTestHelpers";

function createRegexRouteMatcherInput(
    method: HttpMethod,
    path: string,
    compiledPath: string,
    regularExpression: RegExp,
    parameterNames: readonly string[],
    priorityVector: readonly number[],
    signature: string
): RegexRouteMatcherInput
{
    return {
        signature,
        regularExpression,
        record: Object.freeze({
            definition: createRouteDefinition(method, path),
            compiledPath,
            parameterNames,
            priorityVector,
        }),
    };
}

describe("RegexRouteMatcher", () => {
    describe("compile", () => {
        test("groups inputs with the same signature into a single shared method bucket", () => {
            // GET and POST share the same constrained pattern signature.
            // Both should be compiled into one regex entry with a shared method bucket.
            //   GET  /files/:id(\d+)  ─┐
            //   POST /files/:id(\d+)  ─┴─► one entry, two methods in the bucket
            const regexRouteMatcher = RegexRouteMatcher.compile([
                createRegexRouteMatcherInput(
                    HttpMethod.GET, "/files/:id(\\d+)", "/files/:id(\\d+)",
                    /^\/files\/((?:\d+))$/, ["id"], [4, 3], "static:files/constrained:\\d+"
                ),
                createRegexRouteMatcherInput(
                    HttpMethod.POST, "/files/:id(\\d+)", "/files/:id(\\d+)",
                    /^\/files\/((?:\d+))$/, ["id"], [4, 3], "static:files/constrained:\\d+"
                ),
            ]);

            expect(regexRouteMatcher.count()).toBe(2);

            const match = regexRouteMatcher.findMatch("/files/123");

            expect(match).not.toBeNull();
            expect(match?.bucket.get).not.toBeNull();
            expect(match?.bucket.post).not.toBeNull();
        });

        test("sorts entries so higher-specificity patterns are checked before lower-specificity ones", () => {
            // Both patterns match "/files/123" but have different priority vectors.
            //   /files/*         → specificity [4, 1] (static + wildcard)
            //   /files/:id(\d+)  → specificity [4, 3] (static + constrained param)
            // Even though the wildcard is registered first, the constrained param entry
            // must win because it sorts to a higher position in the matcher list.
            const regexRouteMatcher = RegexRouteMatcher.compile([
                createRegexRouteMatcherInput(
                    HttpMethod.GET, "/files/*", "/files/*",
                    /^\/files\/([^/]+)$/, ["wildcard"], [4, 1], "static:files/wildcard"
                ),
                createRegexRouteMatcherInput(
                    HttpMethod.GET, "/files/:id(\\d+)", "/files/:id(\\d+)",
                    /^\/files\/((?:\d+))$/, ["id"], [4, 3], "static:files/constrained:\\d+"
                ),
            ]);

            const match = regexRouteMatcher.findMatch("/files/123");

            expect(match).not.toBeNull();

            const record = resolveCompiledRouteRecord(match!.bucket, HttpMethod.GET);

            expect(record?.compiledPath).toBe("/files/:id(\\d+)");
            expect(match?.capturedValues).toEqual(["123"]);
        });
    });

    describe("findMatch", () => {
        test("returns null when no entry matches the request path", () => {
            const regexRouteMatcher = RegexRouteMatcher.compile([
                createRegexRouteMatcherInput(
                    HttpMethod.GET, "/files/:id(\\d+)", "/files/:id(\\d+)",
                    /^\/files\/((?:\d+))$/, ["id"], [4, 3], "static:files/constrained:\\d+"
                ),
            ]);

            expect(regexRouteMatcher.findMatch("/unknown/path")).toBeNull();
        });

        test("returns a match with empty materialised parameters for parameterless entries", () => {
            // A regex entry with no capture groups skips deferred materialisation and
            // returns emptyRouteParameters directly.
            const regexRouteMatcher = RegexRouteMatcher.compile([
                createRegexRouteMatcherInput(
                    HttpMethod.GET, "/health", "/health",
                    /^\/health$/, [], [4], "static:health"
                ),
            ]);

            const match = regexRouteMatcher.findMatch("/health");

            expect(match).not.toBeNull();
            expect(match?.capturedValues).toBeNull();
            expect(match?.materialisedParameters).toEqual({});
        });

        test("returns a match with captured values deferred to method-level record resolution", () => {
            // Captured values are stored raw on the match and materialised only once the
            // final HTTP-method-specific record is resolved from the bucket.
            const regexRouteMatcher = RegexRouteMatcher.compile([
                createRegexRouteMatcherInput(
                    HttpMethod.GET, "/posts/:slug([a-z]+)", "/posts/:slug([a-z]+)",
                    /^\/posts\/((?:[a-z]+))$/, ["slug"], [4, 3], "static:posts/constrained:[a-z]+"
                ),
            ]);

            const match = regexRouteMatcher.findMatch("/posts/hello");

            expect(match).not.toBeNull();

            const record = resolveCompiledRouteRecord(match!.bucket, HttpMethod.GET);
            const params = materialiseMatchedRouteParameters(match!, record!);

            expect(params).toEqual({
                slug: "hello",
            });
        });
    });
});
