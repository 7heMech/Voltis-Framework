import { describe, expect, test } from "bun:test";

import { BootCheckMode } from "#voltis/modules/Database/Types/BootCheckMode";

describe("BootCheckMode", () => {
    describe("as-const shape", () => {
        test("every boot-check posture has a member with its string-literal value", () => {
            expect(BootCheckMode.Off).toBe("off");
            expect(BootCheckMode.Warn).toBe("warn");
            expect(BootCheckMode.Require).toBe("require");
        });

        test("the surface is locked at exactly the three documented modes", () => {
            // Widening this union silently broadens what
            // `database.bootCheck` accepts — a deliberate change, never
            // an accidental one.
            expect(Object.keys(BootCheckMode).sort()).toEqual(["Off", "Require", "Warn"]);
        });

        test("Object.values enumerates the modes in declaration order — the order validator messages list them in", () => {
            expect(Object.values(BootCheckMode)).toEqual(["off", "warn", "require"]);
        });
    });

    describe("derived-union runtime values", () => {
        test("the enum-style reference and the bare string literal narrow to the same union and compare equal", () => {
            const fromConst: BootCheckMode = BootCheckMode.Warn;
            const fromLiteral: BootCheckMode = "warn";

            expect(fromConst).toBe(fromLiteral);
        });
    });
});
