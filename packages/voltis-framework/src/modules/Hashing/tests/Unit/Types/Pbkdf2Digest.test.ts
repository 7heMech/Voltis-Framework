import { describe, expect, test } from "bun:test";

import { HashAlgorithm } from "#voltis/modules/Hashing/Types/HashAlgorithm";
import type { Pbkdf2HashInfo } from "#voltis/modules/Hashing/Types/HashInfo";
import { Pbkdf2Digest } from "#voltis/modules/Hashing/Types/Pbkdf2Digest";

describe("Pbkdf2Digest", () => {
    describe("as-const shape", () => {
        test("every accepted PBKDF2 inner digest has a member with the string-literal value", () => {
            // The `as const` object is the surface userland imports for
            // enum-style access — both `Pbkdf2Digest.Sha256` and the
            // bare `"sha256"` literal must remain valid at the same
            // call sites. Adding or removing a member is a breaking
            // change (and should ripple through compilation thanks to
            // the single-source-of-truth refactor).
            expect(Pbkdf2Digest.Sha256).toBe("sha256");
            expect(Pbkdf2Digest.Sha384).toBe("sha384");
            expect(Pbkdf2Digest.Sha512).toBe("sha512");
        });

        test("the object exposes exactly three members — SHA-2 family only", () => {
            // SHA-1 and MD5 are deliberately excluded — modern PBKDF2
            // deployments mandate SHA-2 minimum. Pinning the count guards
            // against an accidental widening here that would silently
            // weaken the parser's accept set.
            expect(Object.keys(Pbkdf2Digest).sort()).toEqual([
                "Sha256",
                "Sha384",
                "Sha512",
            ]);
        });
    });

    describe("derived-union runtime values", () => {
        test("plain string literals matching the union are accepted (TypeScript narrowing test)", () => {
            // Same dual-style contract as `HashAlgorithm` etc.: the
            // enum-style reference and the bare string literal must
            // compare equal and narrow to the same union.
            const fromConst: Pbkdf2Digest = Pbkdf2Digest.Sha384;
            const fromLiteral: Pbkdf2Digest = "sha384";
            expect(fromConst).toBe(fromLiteral);
        });
    });

    describe("Pbkdf2HashInfo.digest narrows to the same union (regression — must remain compile-time exhaustive)", () => {
        test("an exhaustive switch over a Pbkdf2HashInfo's digest covers every case without a default", () => {
            // Headline regression: `Pbkdf2HashInfo.digest` used to be
            // typed `string`, which silently widened the
            // discriminated-union narrowing that the rest of the module
            // guarantees. A caller writing
            //
            //   if (info.algorithm === HashAlgorithm.Pbkdf2) {
            //       switch (info.digest) { ... }
            //   }
            //
            // could not exhaustively cover the cases without an
            // explicit assertion. This test pins the type to
            // `Pbkdf2Digest` — the `uncoveredDigest: never` line below
            // FAILS TO COMPILE if anyone widens the field back to
            // `string` (or adds a fourth digest variant without
            // covering it here).
            //
            // The runtime assertions are secondary; the real assertion
            // is the type-check the file passes.
            const info: Pbkdf2HashInfo = {
                algorithm: HashAlgorithm.Pbkdf2,
                iterations: 600_000,
                keyLength: 32,
                digest: Pbkdf2Digest.Sha256,
            };

            let observed: string;
            switch (info.digest)
            {
                case "sha256":
                    observed = "sha256";
                    break;
                case "sha384":
                    observed = "sha384";
                    break;
                case "sha512":
                    observed = "sha512";
                    break;
                default:
                {
                    // If `Pbkdf2HashInfo.digest` is widened back to
                    // `string` (or a new digest is added without
                    // covering it above), `info.digest` here is no
                    // longer `never` and this assignment fails to
                    // compile. That compile-time guard is the whole
                    // point of this test.
                    const uncoveredDigest: never = info.digest;
                    throw new Error(`unreachable: digest widened to ${uncoveredDigest as string}`);
                }
            }

            expect(observed).toBe("sha256");
        });
    });
});
