import { describe, expect, test } from "bun:test";

import { SslMode } from "#voltis/modules/Database/Types/SslMode";

describe("SslMode", () => {
    describe("as-const shape — libpq's own sslmode vocabulary, spelled exactly", () => {
        test("every TLS posture has a member with libpq's spelling, hyphens included", () => {
            // External-standard naming: these strings are libpq's, so
            // `verify-ca` / `verify-full` keep their hyphens — the
            // values operators already know from connection strings.
            expect(SslMode.Disable).toBe("disable");
            expect(SslMode.Require).toBe("require");
            expect(SslMode.VerifyCa).toBe("verify-ca");
            expect(SslMode.VerifyFull).toBe("verify-full");
        });

        test("the surface is locked at exactly the four supported modes", () => {
            expect(Object.keys(SslMode).sort()).toEqual(["Disable", "Require", "VerifyCa", "VerifyFull"]);
        });

        test("Object.values enumerates the modes in declaration order — the order URL sslmode validation reports them in", () => {
            expect(Object.values(SslMode)).toEqual(["disable", "require", "verify-ca", "verify-full"]);
        });
    });

    describe("derived-union runtime values", () => {
        test("the enum-style reference and the bare string literal narrow to the same union and compare equal", () => {
            const fromConst: SslMode = SslMode.VerifyFull;
            const fromLiteral: SslMode = "verify-full";

            expect(fromConst).toBe(fromLiteral);
        });
    });
});
