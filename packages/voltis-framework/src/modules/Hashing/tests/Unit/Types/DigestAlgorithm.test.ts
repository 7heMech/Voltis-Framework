import { describe, expect, test } from "bun:test";

import { DigestAlgorithm } from "#voltis/modules/Hashing/Types/DigestAlgorithm";

describe("DigestAlgorithm", () => {
    describe("as-const shape", () => {
        test("every digest algorithm exposed by Hasher has a member with the string-literal value", () => {
            expect(DigestAlgorithm.Sha256).toBe("sha256");
            expect(DigestAlgorithm.Sha384).toBe("sha384");
            expect(DigestAlgorithm.Sha512).toBe("sha512");
            expect(DigestAlgorithm.Blake2b256).toBe("blake2b256");
            expect(DigestAlgorithm.Blake2b512).toBe("blake2b512");
            expect(DigestAlgorithm.Blake3).toBe("blake3");
            expect(DigestAlgorithm.Md5).toBe("md5");
            expect(DigestAlgorithm.Sha1).toBe("sha1");
        });

        test("the surface is locked at exactly the eight documented algorithms", () => {
            // Adding to this list silently broadens what Hasher.digest
            // accepts — a meaningful change that should be deliberate.
            expect(Object.keys(DigestAlgorithm).sort()).toEqual([
                "Blake2b256",
                "Blake2b512",
                "Blake3",
                "Md5",
                "Sha1",
                "Sha256",
                "Sha384",
                "Sha512",
            ]);
        });
    });
});
