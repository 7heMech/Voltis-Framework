import { describe, expect, test } from "bun:test";

import { ChaCha20Poly1305Driver } from "@voltis/modules/Encryption/Drivers/ChaCha20Poly1305Driver";
import { TamperedPayloadError } from "@voltis/modules/Encryption/Errors/TamperedPayloadError";
import { IvGenerator } from "@voltis/modules/Encryption/Internal/IvGenerator";
import { EncryptionAlgorithm } from "@voltis/modules/Encryption/Types/EncryptionAlgorithm";

function makeDriver(): { driver: ChaCha20Poly1305Driver; ivGenerator: IvGenerator }
{
    const ivGenerator = new IvGenerator();
    const driver = new ChaCha20Poly1305Driver(ivGenerator);
    return { driver, ivGenerator };
}

const TEST_PLAINTEXT = Buffer.from("the-chacha-plaintext", "utf8");
const TEST_AAD       = Buffer.from("v1\x00\x00", "utf8");

describe("ChaCha20Poly1305Driver (backed by @noble/ciphers)", () =>
{
    describe("driver identity", () =>
    {
        test("reports algorithm = chacha20-poly1305, keyLength = 32, ivLength = 12", () =>
        {
            const { driver } = makeDriver();
            expect(driver.algorithm).toBe(EncryptionAlgorithm.ChaCha20Poly1305);
            expect(driver.keyLength).toBe(32);
            expect(driver.ivLength).toBe(12);
        });
    });

    describe("encrypt — output shape", () =>
    {
        test("produces 12-byte IV, plaintext-length ciphertext, and 16-byte tag (Poly1305 always 16 bytes)", async () =>
        {
            const { driver } = makeDriver();
            const key = Buffer.alloc(32, 0x33);

            const result = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });

            expect(result.iv.length).toBe(12);
            expect(result.ciphertext.length).toBe(TEST_PLAINTEXT.length);
            expect(result.tag!.length).toBe(16);
            expect(result.mac).toBeUndefined();
            expect(result.macAlgorithm).toBeUndefined();
        });

        test("successive encrypt calls produce different IVs and different ciphertext bytes", async () =>
        {
            const { driver } = makeDriver();
            const key = Buffer.alloc(32, 0x44);

            const first  = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });
            const second = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });

            expect(first.iv.equals(second.iv)).toBe(false);
            expect(first.ciphertext.equals(second.ciphertext)).toBe(false);
        });

        test("ciphertext is NOT plaintext (sanity)", async () =>
        {
            const { driver } = makeDriver();
            const key = Buffer.alloc(32, 0x55);

            const result = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });
            expect(result.ciphertext.equals(TEST_PLAINTEXT)).toBe(false);
        });
    });

    describe("decrypt — round trip", () =>
    {
        test("encrypt → decrypt returns the original plaintext bytes", async () =>
        {
            const { driver } = makeDriver();
            const key = Buffer.alloc(32, 0x66);

            const { iv, ciphertext, tag } = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });

            const decrypted = await driver.decrypt({
                ciphertext, derivedKey: key, iv, aad: TEST_AAD, tag, mac: undefined, macAlgorithm: undefined,
            });

            expect(decrypted.equals(TEST_PLAINTEXT)).toBe(true);
        });

        test("decrypt returns a Node Buffer (not a raw Uint8Array from noble) — adapter shape preserved", async () =>
        {
            const { driver } = makeDriver();
            const key = Buffer.alloc(32, 0x77);

            const { iv, ciphertext, tag } = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });
            const decrypted = await driver.decrypt({
                ciphertext, derivedKey: key, iv, aad: TEST_AAD, tag, mac: undefined, macAlgorithm: undefined,
            });

            // Buffer is the framework's canonical binary type;
            // returning a raw Uint8Array would propagate noble's
            // type up through the manager and serializer.
            expect(Buffer.isBuffer(decrypted)).toBe(true);
        });
    });

    describe("decrypt — authentication failure modes", () =>
    {
        const { driver } = makeDriver();
        const key = Buffer.alloc(32, 0x88);

        test("tampered ciphertext throws TamperedPayloadError with the driver's algorithm and a `cause` from noble", async () =>
        {
            // noble throws "invalid tag" on auth failure; the
            // driver wraps that with `cause` set so debug logs
            // can chase the underlying error.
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
            expect((thrown as TamperedPayloadError).algorithm).toBe(EncryptionAlgorithm.ChaCha20Poly1305);
            // noble's underlying error is preserved as the cause.
            expect((thrown as TamperedPayloadError).cause).toBeDefined();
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

        test("AAD mismatch throws TamperedPayloadError", async () =>
        {
            const { iv, ciphertext, tag } = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });

            await expect(driver.decrypt({
                ciphertext, derivedKey: key, iv, aad: Buffer.from("wrong-aad"),
                tag, mac: undefined, macAlgorithm: undefined,
            })).rejects.toBeInstanceOf(TamperedPayloadError);
        });

        test("missing tag (programmer error) throws TamperedPayloadError without invoking noble", async () =>
        {
            const { iv, ciphertext } = await driver.encrypt({ plaintext: TEST_PLAINTEXT, derivedKey: key, aad: TEST_AAD });

            // The defensive branch throws BEFORE calling noble —
            // verifiable by `cause === undefined` (a noble-driven
            // failure would have set `cause`).
            let thrown: unknown = null;
            try
            {
                await driver.decrypt({
                    ciphertext, derivedKey: key, iv, aad: TEST_AAD,
                    tag: undefined, mac: undefined, macAlgorithm: undefined,
                });
            }
            catch (error) { thrown = error; }

            expect(thrown).toBeInstanceOf(TamperedPayloadError);
            expect((thrown as TamperedPayloadError).cause).toBeUndefined();
        });
    });

    describe("noble-specific behavior — concatenated tag handling", () =>
    {
        // noble's `encrypt(plaintext)` returns `ciphertext || tag`
        // concatenated. The driver splits them into the envelope's
        // separate `data` and `tag` fields on encrypt and
        // re-concatenates on decrypt. These tests pin the split.

        test("encrypted ciphertext length equals the plaintext length (the trailing 16 bytes are the tag, not ciphertext)", async () =>
        {
            const { driver } = makeDriver();
            const key = Buffer.alloc(32, 0x99);

            const plaintext20 = Buffer.from("twenty-byte-plaintex", "utf8");
            const result = await driver.encrypt({ plaintext: plaintext20, derivedKey: key, aad: TEST_AAD });

            expect(plaintext20.length).toBe(20);
            expect(result.ciphertext.length).toBe(20);
            expect(result.tag!.length).toBe(16);
        });
    });
});
