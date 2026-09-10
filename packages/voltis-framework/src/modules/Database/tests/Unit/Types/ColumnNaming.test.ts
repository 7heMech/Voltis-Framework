import { describe, expect, test } from "bun:test";

import { ColumnNaming } from "@voltis/modules/Database/Types/ColumnNaming";

/**
 * How a table declaration maps property names to column names. The
 * choice is made once, at declaration, and decides the identifiers
 * every statement over that table emits — so a respelling of either
 * member is a change to userland declarations, not an internal
 * detail.
 */

describe("ColumnNaming", () => {
    describe("as-const shape", () => {
        test("the two rules carry their option literals", () => {
            expect(ColumnNaming.SnakeCase).toBe("snake-case");
            expect(ColumnNaming.AsIs).toBe("as-is");
        });

        test("the surface is locked at exactly two rules", () => {
            expect(Object.keys(ColumnNaming).sort()).toEqual(["AsIs", "SnakeCase"]);
        });
    });

    describe("derived-union runtime values", () => {
        test("the reference and the bare literal narrow to the same union", () => {
            const fromConst: ColumnNaming = ColumnNaming.AsIs;
            const fromLiteral: ColumnNaming = "as-is";

            expect(fromConst).toBe(fromLiteral);
        });
    });
});
