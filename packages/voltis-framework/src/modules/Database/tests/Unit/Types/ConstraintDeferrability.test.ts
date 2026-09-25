import { describe, expect, test } from "bun:test";

import { ConstraintDeferrability } from "@voltis/modules/Database/Types/ConstraintDeferrability";

/**
 * When a deferrable foreign key is checked: at the end of each
 * statement, or at commit. The members carry the `INITIALLY …` words
 * in lower case, and `references()` accepts exactly this set — an
 * omitted option is the server's NOT DEFERRABLE, recorded as `null`,
 * so there is no member for it. A respelling of either member is a
 * change to userland declarations and to the vocabulary the
 * `references()` refusal names, not an internal detail.
 */

describe("ConstraintDeferrability", () => {
    describe("as-const shape", () => {
        test("the two timings carry the `initially …` words in lower case", () => {
            expect(ConstraintDeferrability.InitiallyImmediate).toBe("initially immediate");
            expect(ConstraintDeferrability.InitiallyDeferred).toBe("initially deferred");
        });

        test("the surface is locked at exactly two timings — not deferrable is the omitted option, never a member", () => {
            expect(Object.keys(ConstraintDeferrability).sort()).toEqual(["InitiallyDeferred", "InitiallyImmediate"]);
        });
    });

    describe("derived-union runtime values", () => {
        test("the reference and the bare literal narrow to the same union", () => {
            const fromConst: ConstraintDeferrability = ConstraintDeferrability.InitiallyDeferred;
            const fromLiteral: ConstraintDeferrability = "initially deferred";

            expect(fromConst).toBe(fromLiteral);
        });
    });
});
