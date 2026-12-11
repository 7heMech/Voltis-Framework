import { describe, expect, test } from "bun:test";
import {
    extractRequestPathDetails,
    hasTrailingSlash,
    joinRoutePaths,
    normaliseRoutePath,
} from "#voltis/modules/Http/Routing/RoutePath";

describe("RoutePath", () => {
    describe("normaliseRoutePath", () => {
        test("prepends a leading slash and trims trailing slashes", () => {
            expect(normaliseRoutePath("users/")).toBe("/users");
            expect(normaliseRoutePath("/users/profile///")).toBe("/users/profile");
        });

        test("returns the root path when the input is empty", () => {
            expect(normaliseRoutePath("")).toBe("/");
        });
    });

    describe("joinRoutePaths", () => {
        test("joins nested route prefixes without duplicating slashes", () => {
            expect(joinRoutePaths("/api/", "/v1/users/")).toBe("/api/v1/users");
        });

        test("returns the child path when the prefix is the root path", () => {
            expect(joinRoutePaths("/", "/users")).toBe("/users");
        });

        test("returns the prefix when the child path is the root path", () => {
            expect(joinRoutePaths("/api", "/")).toBe("/api");
        });
    });

    describe("extractRequestPathDetails", () => {
        test("extracts the pathname and query string from a full URL", () => {
            expect(extractRequestPathDetails("https://voltis.test/users/123?draft=1#summary")).toEqual({
                pathname: "/users/123",
                queryString: "?draft=1",
            });
        });

        test("returns the root path when the URL has no explicit pathname", () => {
            expect(extractRequestPathDetails("https://voltis.test")).toEqual({
                pathname: "/",
                queryString: "",
            });
        });
    });

    describe("hasTrailingSlash", () => {
        test("returns true for non-root paths that end with a slash", () => {
            expect(hasTrailingSlash("/users/")).toBe(true);
        });

        test("returns false for the root path", () => {
            expect(hasTrailingSlash("/")).toBe(false);
        });
    });
});
