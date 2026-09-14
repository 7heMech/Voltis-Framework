import { describe, expect, test } from "bun:test";

import { CursorProtection } from "@voltis/modules/Pagination/Enums/CursorProtection";

/**
 * The three cursor protections. Their literals are configuration
 * (`database.pagination.cursor`) and a per-call option, so both the
 * spellings and the fact that there are exactly three are contract —
 * the validator's refusal names all three back to the operator.
 */

describe("CursorProtection", () => {
    describe("as-const shape", () => {
        test("each member carries its configuration literal", () => {
            expect(CursorProtection.Encrypted).toBe("encrypted");
            expect(CursorProtection.Signed).toBe("signed");
            expect(CursorProtection.Plain).toBe("plain");
        });

        test("the surface is locked at exactly three protections", () => {
            expect(Object.keys(CursorProtection).sort()).toEqual(["Encrypted", "Plain", "Signed"]);
        });
    });

    describe("derived-union runtime values", () => {
        test("the reference and the bare literal narrow to the same union", () => {
            const fromConst: CursorProtection = CursorProtection.Signed;
            const fromLiteral: CursorProtection = "signed";

            expect(fromConst).toBe(fromLiteral);
        });
    });
});
