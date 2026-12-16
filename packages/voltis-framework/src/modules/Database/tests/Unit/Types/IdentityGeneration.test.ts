import { describe, expect, test } from "bun:test";

import { IdentityGeneration } from "#voltis/modules/Database/Types/IdentityGeneration";

/**
 * How an identity column takes its value. The choice decides the
 * write shapes over the table — ALWAYS removes the key from the
 * insert and update shapes and every write refuses it, BY DEFAULT
 * keeps it optional in an insert — and `identity()` accepts exactly
 * this set, recording the literal as the declaration's
 * `identityGeneration`. A respelling of either member is a change to
 * userland declarations and to the vocabulary the `identity()`
 * refusal names, not an internal detail.
 */

describe("IdentityGeneration", () => {
    describe("as-const shape", () => {
        test("the two generations carry the `generated … as identity` words in lower case", () => {
            expect(IdentityGeneration.Always).toBe("always");
            expect(IdentityGeneration.ByDefault).toBe("by default");
        });

        test("the surface is locked at exactly the two generations Postgres offers", () => {
            expect(Object.keys(IdentityGeneration).sort()).toEqual(["Always", "ByDefault"]);
        });
    });

    describe("derived-union runtime values", () => {
        test("the reference and the bare literal narrow to the same union", () => {
            const fromConst: IdentityGeneration = IdentityGeneration.ByDefault;
            const fromLiteral: IdentityGeneration = "by default";

            expect(fromConst).toBe(fromLiteral);
        });
    });
});
