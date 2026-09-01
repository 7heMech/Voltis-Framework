import { describe, expect, test } from "bun:test";

import { AfterCommitHookFailureMode } from "@voltis/modules/Database/Types/AfterCommitHookFailureMode";

describe("AfterCommitHookFailureMode", () => {
    describe("as-const shape", () => {
        test("both hook-failure policies have a member with its string-literal value", () => {
            expect(AfterCommitHookFailureMode.Log).toBe("log");
            expect(AfterCommitHookFailureMode.Throw).toBe("throw");
        });

        test("the surface is locked to the documented policy pair", () => {
            // The policy governs surfacing only — the commit already
            // stood by hook time — so a third mode would need its own
            // design decision, never an accidental widening.
            expect(Object.keys(AfterCommitHookFailureMode).sort()).toEqual(["Log", "Throw"]);
        });

        test("Object.values enumerates default first — the order validator messages list them in", () => {
            expect(Object.values(AfterCommitHookFailureMode)).toEqual(["log", "throw"]);
        });
    });

    describe("derived-union runtime values", () => {
        test("the enum-style reference and the bare string literal narrow to the same union and compare equal", () => {
            const fromConst: AfterCommitHookFailureMode = AfterCommitHookFailureMode.Throw;
            const fromLiteral: AfterCommitHookFailureMode = "throw";

            expect(fromConst).toBe(fromLiteral);
        });
    });
});
