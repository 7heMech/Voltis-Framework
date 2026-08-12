import { describe, expect, test } from "bun:test";
import { cloneRouteBodyLimit } from "@voltis/modules/Http/Routing/Helpers/cloneRouteBodyLimit";
import { createInheritedRouteBodyLimit } from "@voltis/modules/Http/Routing/Helpers/createInheritedRouteBodyLimit";
import type { RouteBodyLimit } from "@voltis/modules/Http/Routing/Types/RouteBodyLimit";

describe("RouteBodyLimit holder", () => {
    describe("createInheritedRouteBodyLimit()", () => {
        test("starts with maxBytes null — the inherit-the-global sentinel", () => {
            expect(createInheritedRouteBodyLimit()).toEqual({ maxBytes: null });
        });

        test("returns a fresh holder per call — two routes never share one by accident", () => {
            const first = createInheritedRouteBodyLimit();
            const second = createInheritedRouteBodyLimit();

            first.maxBytes = 1024;

            expect(second.maxBytes).toBeNull();
        });
    });

    describe("cloneRouteBodyLimit()", () => {
        test("copies the current maxBytes value", () => {
            expect(cloneRouteBodyLimit({ maxBytes: 4096 })).toEqual({ maxBytes: 4096 });
            expect(cloneRouteBodyLimit({ maxBytes: null })).toEqual({ maxBytes: null });
        });

        test("clone and original are independent — mutating one never leaks into the other", () => {
            // This independence is what stops one route's `.maxBodySize(...)`
            // bleeding into its group siblings (the cors/produces isolation rule).
            const original: RouteBodyLimit = { maxBytes: 2048 };
            const clone = cloneRouteBodyLimit(original);

            clone.maxBytes = 8192;
            expect(original.maxBytes).toBe(2048);

            original.maxBytes = null;
            expect(clone.maxBytes).toBe(8192);
        });
    });
});
