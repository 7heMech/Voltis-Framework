import { describe, expect, test } from "bun:test";
import { defineMiddlewareAliases, type MiddlewareAliasKey } from "@voltis/modules/Http/Middleware/Types/MiddlewareAliasKey";

describe("MiddlewareAliasKey", () => {
    describe("defineMiddlewareAliases", () => {
        test("maps each key to its own string value at runtime", () => {
            const aliases = defineMiddlewareAliases("Auth", "Throttle");

            expect(aliases.Auth).toBe("Auth" as MiddlewareAliasKey);
            expect(aliases.Throttle).toBe("Throttle" as MiddlewareAliasKey);
        });

        test("returns an object whose keys exactly match the provided names", () => {
            const aliases = defineMiddlewareAliases("Alpha", "Beta");

            expect(Object.keys(aliases)).toEqual(["Alpha", "Beta"]);
        });

        test("single key produces a single-entry object", () => {
            const aliases = defineMiddlewareAliases("OnlyAlias");

            expect(Object.keys(aliases)).toHaveLength(1);
            expect(aliases.OnlyAlias).toBe("OnlyAlias" as MiddlewareAliasKey);
        });

        test("each call returns a new independent object", () => {
            const first = defineMiddlewareAliases("Foo");
            const second = defineMiddlewareAliases("Foo");

            expect(first).not.toBe(second);
        });

        test("all key values are strings at runtime (branded types are compile-time only)", () => {
            const aliases = defineMiddlewareAliases("X", "Y");

            expect(typeof aliases.X).toBe("string");
            expect(typeof aliases.Y).toBe("string");
        });
    });
});
