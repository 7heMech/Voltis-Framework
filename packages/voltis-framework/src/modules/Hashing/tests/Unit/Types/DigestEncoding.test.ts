import { describe, expect, test } from "bun:test";

import { DigestEncoding } from "@voltis/modules/Hashing/Types/DigestEncoding";

describe("DigestEncoding", () => {
    test("exposes exactly the three encodings supported by Bun.CryptoHasher.digest", () => {
        expect(DigestEncoding.Hex).toBe("hex");
        expect(DigestEncoding.Base64).toBe("base64");
        expect(DigestEncoding.Base64Url).toBe("base64url");
        expect(Object.keys(DigestEncoding).sort()).toEqual([
            "Base64",
            "Base64Url",
            "Hex",
        ]);
    });
});
