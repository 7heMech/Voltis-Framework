import { describe, expect, test } from "bun:test";

import { LockStrength } from "#voltis/modules/Database/Types/LockStrength";

/**
 * The lock strengths carry the SERVER's own words, so the clause a
 * builder emits and the strength an error names are the same string.
 * A respelling here would change both a statement's SQL and the
 * message a caller reads when a locking select is refused outside a
 * transaction.
 */

describe("LockStrength", () => {
    describe("as-const shape", () => {
        test("each member is the `for …` clause's own spelling", () => {
            expect(LockStrength.Update).toBe("update");
            expect(LockStrength.NoKeyUpdate).toBe("no key update");
            expect(LockStrength.Share).toBe("share");
            expect(LockStrength.KeyShare).toBe("key share");
        });

        test("the surface is locked at exactly the four strengths Postgres offers", () => {
            expect(Object.keys(LockStrength).sort()).toEqual(["KeyShare", "NoKeyUpdate", "Share", "Update"]);
        });
    });

    describe("derived-union runtime values", () => {
        test("the reference and the bare literal narrow to the same union", () => {
            const fromConst: LockStrength = LockStrength.NoKeyUpdate;
            const fromLiteral: LockStrength = "no key update";

            expect(fromConst).toBe(fromLiteral);
        });
    });
});
