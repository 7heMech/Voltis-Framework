import { describe, expect, test } from "bun:test";

import { IndexMethod } from "@voltis/modules/Database/Types/IndexMethod";

/**
 * The access method an index is built with. The members carry the
 * `USING …` method names in lower case, `using()` accepts exactly this
 * set, and `btree` is the method every index declaration records when
 * `using()` is never called — so a respelling of any member is a
 * change to userland declarations, to the resolved default and to the
 * vocabulary the `using()` refusal names, not an internal detail.
 */

describe("IndexMethod", () => {
    describe("as-const shape", () => {
        test("the five methods carry the `using …` names in lower case", () => {
            expect(IndexMethod.Btree).toBe("btree");
            expect(IndexMethod.Gin).toBe("gin");
            expect(IndexMethod.Gist).toBe("gist");
            expect(IndexMethod.Hash).toBe("hash");
            expect(IndexMethod.Brin).toBe("brin");
        });

        test("the surface is locked at exactly the five methods a declaration may name", () => {
            expect(Object.keys(IndexMethod).sort()).toEqual(["Brin", "Btree", "Gin", "Gist", "Hash"]);
        });
    });

    describe("derived-union runtime values", () => {
        test("the reference and the bare literal narrow to the same union", () => {
            const fromConst: IndexMethod = IndexMethod.Gin;
            const fromLiteral: IndexMethod = "gin";

            expect(fromConst).toBe(fromLiteral);
        });
    });
});
