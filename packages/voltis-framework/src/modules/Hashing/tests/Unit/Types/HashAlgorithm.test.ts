import { describe, expect, test } from "bun:test";

import { HashAlgorithm } from "@voltis/modules/Hashing/Types/HashAlgorithm";

describe("HashAlgorithm", () => {
    describe("as-const shape", () => {
        test("every password algorithm we ship has a member with the string-literal value", () => {
            // The `as const` object is the surface userland imports for
            // enum-style access; every entry is part of the public API
            // contract. Adding/removing a member is a breaking change.
            expect(HashAlgorithm.Argon2id).toBe("argon2id");
            expect(HashAlgorithm.Bcrypt).toBe("bcrypt");
            expect(HashAlgorithm.Scrypt).toBe("scrypt");
            expect(HashAlgorithm.Pbkdf2).toBe("pbkdf2");
        });

        test("the object exposes exactly four members — no more, no less", () => {
            // Guard against accidental additions that would broaden
            // the union without thought.
            expect(Object.keys(HashAlgorithm).sort()).toEqual([
                "Argon2id",
                "Bcrypt",
                "Pbkdf2",
                "Scrypt",
            ]);
        });
    });

    describe("derived-union runtime values", () => {
        test("plain string literals matching the union are accepted (TypeScript narrowing test)", () => {
            // The whole point of the `as const` + derived-union pattern
            // is that "argon2id" the string and `HashAlgorithm.Argon2id`
            // the reference compare equal at runtime *and* both narrow
            // to the same union at compile time.
            const fromConst: HashAlgorithm = HashAlgorithm.Bcrypt;
            const fromLiteral: HashAlgorithm = "bcrypt";
            expect(fromConst).toBe(fromLiteral);
        });
    });
});
