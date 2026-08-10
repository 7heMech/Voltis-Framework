import { describe, expect, test } from "bun:test";
import {
    defineMiddlewareGroups,
    HttpGroup,
    type MiddlewareGroupKey,
} from "@voltis/modules/Http/Middleware/Types/MiddlewareGroupKey";

describe("MiddlewareGroupKey", () => {
    describe("defineMiddlewareGroups", () => {
        test("maps each key to its own string value at runtime", () => {
            const groups = defineMiddlewareGroups("Admin", "Premium");

            expect(groups.Admin).toBe("Admin" as MiddlewareGroupKey);
            expect(groups.Premium).toBe("Premium" as MiddlewareGroupKey);
        });

        test("returns an object whose keys exactly match the provided names", () => {
            const groups = defineMiddlewareGroups("Alpha", "Beta", "Gamma");

            expect(Object.keys(groups)).toEqual(["Alpha", "Beta", "Gamma"]);
        });

        test("single key produces a single-entry object", () => {
            const groups = defineMiddlewareGroups("OnlyKey");

            expect(Object.keys(groups)).toHaveLength(1);
            expect(groups.OnlyKey).toBe("OnlyKey" as MiddlewareGroupKey);
        });

        test("each call returns a new independent object", () => {
            const first = defineMiddlewareGroups("Foo");
            const second = defineMiddlewareGroups("Foo");

            expect(first).not.toBe(second);
        });

        test("all key values are strings at runtime (branded types are compile-time only)", () => {
            const groups = defineMiddlewareGroups("X", "Y");

            expect(typeof groups.X).toBe("string");
            expect(typeof groups.Y).toBe("string");
        });
    });

    describe("HttpGroup", () => {
        test("provides Web, Api, and Auth as pre-defined typed keys", () => {
            expect(HttpGroup.Web).toBe("Web" as MiddlewareGroupKey);
            expect(HttpGroup.Api).toBe("Api" as MiddlewareGroupKey);
            expect(HttpGroup.Auth).toBe("Auth" as MiddlewareGroupKey);
        });

        test("all HttpGroup values are strings at runtime", () => {
            expect(typeof HttpGroup.Web).toBe("string");
            expect(typeof HttpGroup.Api).toBe("string");
            expect(typeof HttpGroup.Auth).toBe("string");
        });

        test("HttpGroup contains exactly three framework-provided keys", () => {
            expect(Object.keys(HttpGroup)).toEqual(["Web", "Api", "Auth"]);
        });
    });
});
