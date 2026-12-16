import { describe, expect, spyOn, test } from "bun:test";

import * as nodeCrypto from "node:crypto";

import { ApplicationKeyGenerator } from "#voltis/modules/Console/Env/ApplicationKeyGenerator";
import { KeyManager } from "#voltis/modules/Encryption/KeyManager";

/**
 * The APP_KEY factory behind `key:generate` / `key:rotate`. The
 * contract under test: every key is 32 random bytes in the exact
 * canonical `base64:` + standard-base64 form `KeyManager.parseAppKey`
 * consumes, round-tripped through that real parser at generation time
 * so the generator and the runtime can never drift on format.
 */
const APP_KEY_PREFIX = "base64:";

// 32 bytes → ceil(32 / 3) × 4 = 44 base64 characters, ending in exactly
// one padding '=' (32 mod 3 = 2), using the standard alphabet only.
const standardBase64KeyPattern = /^[A-Za-z0-9+/]{43}=$/;

describe("ApplicationKeyGenerator", () => {
    describe("generate — canonical raw form", () => {
        test("raw is the base64: prefix followed by 44 standard-alphabet base64 characters", () => {
            const generatedKey = ApplicationKeyGenerator.generate();

            expect(generatedKey.raw.startsWith(APP_KEY_PREFIX)).toBe(true);

            const base64Portion = generatedKey.raw.slice(APP_KEY_PREFIX.length);

            expect(base64Portion.length).toBe(44);
            expect(base64Portion).toMatch(standardBase64KeyPattern);

            // Canonical form is the standard alphabet — never base64url.
            expect(base64Portion.includes("-")).toBe(false);
            expect(base64Portion.includes("_")).toBe(false);
        });

        test("the base64 portion decodes to exactly 32 bytes, and those bytes are the material's ikm", () => {
            const generatedKey = ApplicationKeyGenerator.generate();
            const decoded = Buffer.from(generatedKey.raw.slice(APP_KEY_PREFIX.length), "base64");

            expect(decoded.length).toBe(32);
            expect(generatedKey.material.ikm.equals(decoded)).toBe(true);
        });
    });

    describe("generate — parser round-trip parity", () => {
        test("KeyManager.parseAppKey accepts the raw form and reproduces the material byte-for-byte", () => {
            const generatedKey = ApplicationKeyGenerator.generate();
            const reparsed = KeyManager.parseAppKey(generatedKey.raw);

            expect(reparsed.kid).toBe(generatedKey.material.kid);
            expect(reparsed.ikm.equals(generatedKey.material.ikm)).toBe(true);
            expect(reparsed.raw).toBe(generatedKey.raw);
            expect(generatedKey.material.raw).toBe(generatedKey.raw);
        });

        test("the kid is the 16-hex-character fingerprint the encryption payload format expects", () => {
            const generatedKey = ApplicationKeyGenerator.generate();

            expect(generatedKey.material.kid).toMatch(/^[0-9a-f]{16}$/);
        });
    });

    describe("generate — entropy source", () => {
        test("draws exactly 32 bytes from node:crypto randomBytes, and the key embeds those exact bytes", () => {
            // Shape and distinctness checks cannot tell a CSPRNG from
            // Math.random() filler — this is the guard that pins the
            // SOURCE. The spy passes through to the real randomBytes,
            // so the generated key stays real entropy.
            const randomBytesSpy = spyOn(nodeCrypto, "randomBytes");

            try
            {
                const generatedKey = ApplicationKeyGenerator.generate();

                expect(randomBytesSpy).toHaveBeenCalledTimes(1);
                expect(randomBytesSpy).toHaveBeenCalledWith(32);

                // The emitted key is the spy's exact bytes — the output
                // genuinely derives from the CSPRNG draw, with no other
                // entropy path in between.
                const drawnBytes = randomBytesSpy.mock.results[0]?.value as Buffer;

                expect(generatedKey.raw).toBe(`base64:${drawnBytes.toString("base64")}`);
            }
            finally
            {
                randomBytesSpy.mockRestore();
            }
        });
    });

    describe("generate — randomness", () => {
        test("two consecutive calls produce different keys and different kids", () => {
            const firstKey = ApplicationKeyGenerator.generate();
            const secondKey = ApplicationKeyGenerator.generate();

            expect(firstKey.raw).not.toBe(secondKey.raw);
            expect(firstKey.material.kid).not.toBe(secondKey.material.kid);
        });

        test("a run of generated keys is collision-free", () => {
            const generatedRaws = new Set<string>();
            const generatedKids = new Set<string>();

            for (let generationIndex = 0; generationIndex < 32; generationIndex += 1)
            {
                const generatedKey = ApplicationKeyGenerator.generate();
                generatedRaws.add(generatedKey.raw);
                generatedKids.add(generatedKey.material.kid);
            }

            expect(generatedRaws.size).toBe(32);
            expect(generatedKids.size).toBe(32);
        });
    });
});
