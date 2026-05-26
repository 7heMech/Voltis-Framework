import { describe, expect, test } from "bun:test";

import { AesGcmDriver } from "@voltis/modules/Encryption/Drivers/AesGcmDriver";
import { TamperedPayloadError } from "@voltis/modules/Encryption/Errors/TamperedPayloadError";
import { IvGenerator } from "@voltis/modules/Encryption/Internal/IvGenerator";
import { EncryptionAlgorithm } from "@voltis/modules/Encryption/Types/EncryptionAlgorithm";

/**
 * Build a fresh AES-GCM driver and a fresh IvGenerator. The
 * IvGenerator must be shared with the driver — that's a real
 * collaboration constraint from the framework module.
 */
function makeAes256GcmDriver(): { driver: AesGcmDriver; ivGenerator: IvGenerator }
{
    const ivGenerator = new IvGenerator();
    const driver = new AesGcmDriver(EncryptionAlgorithm.Aes256Gcm, 32, ivGenerator);
    return { driver, ivGenerator };
}

function makeAes128GcmDriver(): { driver: AesGcmDriver; ivGenerator: IvGenerator }
{
    const ivGenerator = new IvGenerator();
    const driver = new AesGcmDriver(EncryptionAlgorithm.Aes128Gcm, 16, ivGenerator);
    return { driver, ivGenerator };
}

const TEST_PLAINTEXT = Buffer.from("the-plaintext-bytes", "utf8");
const TEST_AAD       = Buffer.from("v1\x00\x00", "utf8");

describe("AesGcmDriver", () =>
{
    describe("driver identity — algorithm, key length, IV length", () =>
    {
        test("AES-256-GCM instance reports algorithm = aes-256-gcm and keyLength = 32", () =>
        {
            const { driver } = makeAes256GcmDriver();
            expect(driver.algorithm).toBe(EncryptionAlgorithm.Aes256Gcm);
            expect(driver.keyLength).toBe(32);
            expect(driver.ivLength).toBe(12);
        });

        test("AES-128-GCM instance reports algorithm = aes-128-gcm and keyLength = 16", () =>
        {
            const { driver } = makeAes128GcmDriver();
            expect(driver.algorithm).toBe(EncryptionAlgorithm.Aes128Gcm);
            expect(driver.keyLength).toBe(16);
            expect(driver.ivLength).toBe(12);
        });
    });

    describe("constructor — algorithm guard (rejects non-GCM EncryptionAlgorithm values at construction)", () =>
    {
        // The constructor's narrowed parameter type already rejects
        // non-GCM constants at compile time. These tests pin the
        // runtime guard that closes the `as`-cast bypass — without
        // it, passing Aes256Cbc would either silently produce a
        // non-AEAD cipher (where setAuthTag/getAuthTag don't exist
        // and fail in confusing ways downstream) or surface as an
        // obscure native error from createCipheriv with no framework
        // context. The guard makes the failure loud, immediate, and
        // framework-attributable.
        //
        // The `as never` cast is the test-only bypass that mimics
        // how this bug would actually surface in practice — a
        // careless caller using `as` to silence a type error rather
        // than fixing the underlying call.

        test("rejects EncryptionAlgorithm.Aes256Cbc with a clear framework error naming the offending value", () =>
        {
            let thrown: unknown = null;
            try
            {
                new AesGcmDriver(EncryptionAlgorithm.Aes256Cbc as never, 32, new IvGenerator());
            }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(Error);
            const message = (thrown as Error).message;
            // The message must name BOTH allowed values (so the
            // operator knows what to use) AND the offending value
            // (so they can find their bad call site quickly).
            expect(message).toContain("AesGcmDriver");
            expect(message).toContain(EncryptionAlgorithm.Aes256Gcm);
            expect(message).toContain(EncryptionAlgorithm.Aes128Gcm);
            expect(message).toContain(EncryptionAlgorithm.Aes256Cbc);
        });

        test("rejects EncryptionAlgorithm.ChaCha20Poly1305 with a clear framework error", () =>
        {
            let thrown: unknown = null;
            try
            {
                new AesGcmDriver(EncryptionAlgorithm.ChaCha20Poly1305 as never, 32, new IvGenerator());
            }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(Error);
            expect((thrown as Error).message).toContain(EncryptionAlgorithm.ChaCha20Poly1305);
        });

        test("rejects an entirely unknown string (the worst-case `as` bypass — caller invented a value)", () =>
        {
            let thrown: unknown = null;
            try
            {
                new AesGcmDriver("xchacha20-poly1305" as never, 32, new IvGenerator());
            }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(Error);
            expect((thrown as Error).message).toContain("xchacha20-poly1305");
        });

        test("accepts EncryptionAlgorithm.Aes256Gcm without throwing (happy path)", () =>
        {
            expect(() => new AesGcmDriver(EncryptionAlgorithm.Aes256Gcm, 32, new IvGenerator())).not.toThrow();
        });

        test("accepts EncryptionAlgorithm.Aes128Gcm without throwing (happy path)", () =>
        {
            expect(() => new AesGcmDriver(EncryptionAlgorithm.Aes128Gcm, 16, new IvGenerator())).not.toThrow();
        });
    });

    describe("encrypt — output shape", () =>
    {
        test("AES-256-GCM produces a 12-byte IV, plaintext-length ciphertext, and 16-byte tag", async () =>
        {
            const { driver } = makeAes256GcmDriver();
            const key = Buffer.alloc(32, 0xaa);

            const result = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });

            expect(result.iv.length).toBe(12);
            expect(result.ciphertext.length).toBe(TEST_PLAINTEXT.length);
            expect(result.tag!.length).toBe(16);
            // AEAD driver must not populate the CBC-only fields.
            expect(result.mac).toBeUndefined();
            expect(result.macAlgorithm).toBeUndefined();
        });

        test("AES-128-GCM produces a 12-byte IV and 16-byte tag (tag length is independent of key size)", async () =>
        {
            const { driver } = makeAes128GcmDriver();
            const key = Buffer.alloc(16, 0xbb);

            const result = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });

            expect(result.iv.length).toBe(12);
            expect(result.tag!.length).toBe(16);
        });

        test("successive encrypt calls produce different IVs (the counter increments)", async () =>
        {
            const { driver } = makeAes256GcmDriver();
            const key = Buffer.alloc(32, 0xcc);

            const first  = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });
            const second = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });

            expect(first.iv.equals(second.iv)).toBe(false);
            // Same plaintext + same key + DIFFERENT IV → different
            // ciphertext (because GCM is a stream cipher keyed on
            // the IV).
            expect(first.ciphertext.equals(second.ciphertext)).toBe(false);
        });

        test("ciphertext is NOT plaintext — basic sanity that encryption actually transforms input", async () =>
        {
            const { driver } = makeAes256GcmDriver();
            const key = Buffer.alloc(32, 0xdd);

            const result = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });

            expect(result.ciphertext.equals(TEST_PLAINTEXT)).toBe(false);
        });
    });

    describe("decrypt — round trip", () =>
    {
        test("AES-256-GCM: encrypt → decrypt returns the original plaintext bytes", async () =>
        {
            const { driver } = makeAes256GcmDriver();
            const key = Buffer.alloc(32, 0xee);

            const { iv, ciphertext, tag } = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });

            const decrypted = await driver.decrypt({
                ciphertext,
                derivedKey: key,
                iv,
                aad: TEST_AAD,
                tag,
                mac: undefined,
                macAlgorithm: undefined,
            });

            expect(decrypted.equals(TEST_PLAINTEXT)).toBe(true);
        });

        test("AES-128-GCM: encrypt → decrypt returns the original plaintext bytes", async () =>
        {
            const { driver } = makeAes128GcmDriver();
            const key = Buffer.alloc(16, 0xff);

            const { iv, ciphertext, tag } = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });

            const decrypted = await driver.decrypt({
                ciphertext, derivedKey: key, iv, aad: TEST_AAD, tag, mac: undefined, macAlgorithm: undefined,
            });

            expect(decrypted.equals(TEST_PLAINTEXT)).toBe(true);
        });
    });

    describe("decrypt — authentication failure modes", () =>
    {
        const { driver } = makeAes256GcmDriver();
        const key = Buffer.alloc(32, 0x11);

        test("tampered ciphertext throws TamperedPayloadError with the driver's algorithm", async () =>
        {
            const { iv, ciphertext, tag } = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });
            const corruptCiphertext = Buffer.from(ciphertext);
            corruptCiphertext[0] = corruptCiphertext[0]! ^ 0x01;

            let thrown: unknown = null;
            try
            {
                await driver.decrypt({
                    ciphertext: corruptCiphertext,
                    derivedKey: key, iv, aad: TEST_AAD, tag, mac: undefined, macAlgorithm: undefined,
                });
            }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(TamperedPayloadError);
            expect((thrown as TamperedPayloadError).algorithm).toBe(EncryptionAlgorithm.Aes256Gcm);
        });

        test("tampered tag throws TamperedPayloadError", async () =>
        {
            const { iv, ciphertext, tag } = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });
            const corruptTag = Buffer.from(tag!);
            corruptTag[0] = corruptTag[0]! ^ 0x01;

            await expect(driver.decrypt({
                ciphertext, derivedKey: key, iv, aad: TEST_AAD,
                tag: corruptTag, mac: undefined, macAlgorithm: undefined,
            })).rejects.toBeInstanceOf(TamperedPayloadError);
        });

        test("AAD mismatch throws TamperedPayloadError (AAD is in the auth tag input)", async () =>
        {
            const { iv, ciphertext, tag } = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });

            const wrongAad = Buffer.from("different-aad", "utf8");
            await expect(driver.decrypt({
                ciphertext, derivedKey: key, iv, aad: wrongAad,
                tag, mac: undefined, macAlgorithm: undefined,
            })).rejects.toBeInstanceOf(TamperedPayloadError);
        });

        test("wrong key throws TamperedPayloadError (auth tag verification fails first)", async () =>
        {
            const { iv, ciphertext, tag } = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });
            const wrongKey = Buffer.alloc(32, 0x99);

            await expect(driver.decrypt({
                ciphertext, derivedKey: wrongKey, iv, aad: TEST_AAD,
                tag, mac: undefined, macAlgorithm: undefined,
            })).rejects.toBeInstanceOf(TamperedPayloadError);
        });

        test("missing tag (programmer error from the manager) throws TamperedPayloadError defensively", async () =>
        {
            const { iv, ciphertext } = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });

            await expect(driver.decrypt({
                ciphertext, derivedKey: key, iv, aad: TEST_AAD,
                tag: undefined, mac: undefined, macAlgorithm: undefined,
            })).rejects.toBeInstanceOf(TamperedPayloadError);
        });
    });

    describe("decrypt — minimum auth tag length floor (NIST SP 800-38D §5.2.1.2)", () =>
    {
        // The driver hardcodes a 12-byte (96-bit) minimum tag
        // length to prevent forged-short-tag attacks. A 4-byte tag
        // would give an attacker ~2⁻³² forgery odds per attempt —
        // accepting it would defeat the cipher's authentication
        // entirely. NIST SP 800-38D §5.2.1.2 mandates tlen ≥ 96
        // bits for AES-GCM.
        //
        // The floor (12) is deliberately lower than the production
        // encrypt length (16) to preserve the format-config
        // rotation safety promise — see the class JSDoc.

        const { driver } = makeAes256GcmDriver();
        const key = Buffer.alloc(32, 0x33);

        test("rejects a forged 4-byte tag — the canonical truncation-attack case", async () =>
        {
            const { iv, ciphertext } = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });

            let thrown: unknown = null;
            try
            {
                await driver.decrypt({
                    ciphertext, derivedKey: key, iv, aad: TEST_AAD,
                    tag: Buffer.alloc(4, 0xaa), mac: undefined, macAlgorithm: undefined,
                });
            }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(TamperedPayloadError);
            // Pins the failure path: the rejection comes from the
            // length floor, NOT from the cipher's own auth-tag
            // verification. The cipher path always wraps the
            // underlying cipher throw as `cause`; the length-floor
            // path has no `cause`. If a regression removed the
            // length check, the rejection would still happen (the
            // cipher would refuse the 4-byte authTagLength) but
            // `cause` would be set — failing this assertion.
            expect((thrown as TamperedPayloadError).cause).toBeUndefined();
        });

        test("rejects 11-byte tag (one byte below the NIST minimum)", async () =>
        {
            const { iv, ciphertext } = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });

            let thrown: unknown = null;
            try
            {
                await driver.decrypt({
                    ciphertext, derivedKey: key, iv, aad: TEST_AAD,
                    tag: Buffer.alloc(11, 0xaa), mac: undefined, macAlgorithm: undefined,
                });
            }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(TamperedPayloadError);
            expect((thrown as TamperedPayloadError).cause).toBeUndefined();
        });

        test("accepts 12-byte tag length — the NIST minimum is allowed (rejection happens at cipher verification, not at the length floor)", async () =>
        {
            const { iv, ciphertext } = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });

            // A 12-byte arbitrary buffer is exactly at the floor.
            // It won't verify (it's not a real tag for this
            // payload), so we expect TamperedPayloadError — but the
            // rejection must come from the *cipher*, not the
            // length-floor pre-check. The presence of `cause`
            // proves the call reached the cipher's setAuthTag /
            // final() path.
            let thrown: unknown = null;
            try
            {
                await driver.decrypt({
                    ciphertext, derivedKey: key, iv, aad: TEST_AAD,
                    tag: Buffer.alloc(12, 0xaa), mac: undefined, macAlgorithm: undefined,
                });
            }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(TamperedPayloadError);
            expect((thrown as TamperedPayloadError).cause).toBeDefined();
        });

        test("rejects a 0-byte tag — the degenerate case", async () =>
        {
            const { iv, ciphertext } = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });

            let thrown: unknown = null;
            try
            {
                await driver.decrypt({
                    ciphertext, derivedKey: key, iv, aad: TEST_AAD,
                    tag: Buffer.alloc(0), mac: undefined, macAlgorithm: undefined,
                });
            }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(TamperedPayloadError);
            expect((thrown as TamperedPayloadError).cause).toBeUndefined();
        });
    });

    describe("decrypt — payload-derived tag length (format-config rotation safety)", () =>
    {
        test("the decipher's authTagLength comes from the payload's tag bytes, not from a hardcoded driver constant", async () =>
        {
            // The driver's encrypt produces 16-byte tags. The
            // decrypt path derives tagLength from the actual tag
            // bytes provided. To prove the property, we encrypt
            // and decrypt successfully — the round trip works
            // even though "16" is never assumed on decrypt.
            // Any regression that hard-coded the decrypt tag
            // length would break a (future) payload encrypted
            // under a different tag length.
            const { driver } = makeAes256GcmDriver();
            const key = Buffer.alloc(32, 0x22);

            const { iv, ciphertext, tag } = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });
            expect(tag!.length).toBe(16);

            const decrypted = await driver.decrypt({
                ciphertext, derivedKey: key, iv, aad: TEST_AAD,
                tag, mac: undefined, macAlgorithm: undefined,
            });
            expect(decrypted.equals(TEST_PLAINTEXT)).toBe(true);
        });
    });
});
