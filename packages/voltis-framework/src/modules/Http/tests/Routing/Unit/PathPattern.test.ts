import { describe, expect, test } from "bun:test";

import { PathPattern } from "#voltis/modules/Http/Routing/PathPattern";

function matches(pattern: string, path: string): boolean
{
    // Split the request path the same way RequestUrl.segments() does
    // (positional fidelity: strip only the single leading-slash artefact).
    const segments = path === "/" ? [] : path.slice(1).split("/");
    return PathPattern.compile(pattern).matches(segments);
}

describe("PathPattern", () => {
    describe("single-segment wildcard '*' is segment-bounded", () => {
        test("'admin/*' matches one segment below, but NOT deeper", () => {
            expect(matches("admin/*", "/admin/users")).toBe(true);
            expect(matches("admin/*", "/admin/users/5")).toBe(false);
            expect(matches("admin/*", "/admin")).toBe(false);
        });

        test("'*' never spans a slash and multiple '*' are allowed", () => {
            expect(matches("*/edit", "/posts/edit")).toBe(true);
            expect(matches("*/edit", "/edit")).toBe(false);
            expect(matches("*/edit", "/a/b/edit")).toBe(false);
            expect(matches("*/*/edit", "/a/b/edit")).toBe(true);
        });
    });

    describe("greedy tail '**'", () => {
        test("'admin/**' matches admin itself and any depth below", () => {
            expect(matches("admin/**", "/admin")).toBe(true);
            expect(matches("admin/**", "/admin/users")).toBe(true);
            expect(matches("admin/**", "/admin/users/5/edit")).toBe(true);
        });

        test("'**' alone matches everything, including the root", () => {
            expect(matches("**", "/")).toBe(true);
            expect(matches("**", "/anything/at/all")).toBe(true);
        });

        test("'**' must be the final segment", () => {
            expect(() => PathPattern.compile("a/**/b")).toThrow();
        });
    });

    describe("anchoring, normalisation, and case sensitivity", () => {
        test("matching is full-path anchored (no substring matches)", () => {
            expect(matches("users", "/users")).toBe(true);
            expect(matches("users", "/users/5")).toBe(false);
            expect(matches("users", "/v1/users")).toBe(false);
        });

        test("a leading slash and a trailing slash in the pattern are normalised away", () => {
            expect(matches("/admin/*", "/admin/users")).toBe(true);
            expect(matches("admin/", "/admin")).toBe(true);
        });

        test("the root pattern '/' matches only the root path", () => {
            expect(matches("/", "/")).toBe(true);
            expect(matches("/", "/x")).toBe(false);
        });

        test("matching is case-sensitive, consistent with URL path semantics and routing", () => {
            expect(matches("admin/*", "/Admin/users")).toBe(false);
        });

        test("a trailing-slash empty segment is matched by '*' (positional fidelity of the pure matcher)", () => {
            // '/foo/' splits to ['foo', ''] — the trailing empty segment is a
            // real position, which '*' (any single segment, including empty)
            // matches. This is the PURE matcher's positional behaviour.
            //
            // RequestUrl.is() deliberately trims trailing empty segments
            // before reaching the matcher (to stay consistent with the
            // router, which routes /foo/ to /foo), so `url.is("foo/*")` does
            // NOT match `/foo/` — that trailing-slash normalisation lives at
            // the is() layer, not here. See RequestUrl.test.ts.
            expect(matches("foo/*", "/foo/")).toBe(true);
        });
    });
});
